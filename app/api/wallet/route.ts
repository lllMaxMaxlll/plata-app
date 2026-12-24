import { txKeyboard } from "@/lib/tx-actions"
import { sameSecret } from "@/lib/secret"
import { enforceRateLimit } from "@/lib/server-api"
import { formatExpenseLine } from "@/lib/expense-message"
import { accountKeyboard, formatRegistered } from "@/lib/telegram"
import { sendMessage, telegramConfigured, allowedChatId } from "@/lib/telegram-api"
import { connect, chooseExpenseCategory, writeExpense, type BotClient } from "@/lib/bot-session"
import {
  readWalletPayload,
  parseWalletAmount,
  parseCardMapping,
  resolveWalletAccount,
  cardKey,
  walletEventRow,
  DUPLICATE_WINDOW_MS,
  MAX_CARD_NAME,
  type WalletOutcome,
} from "@/lib/wallet"
import { formatCurrency, type Account } from "@/lib/finance-data"

/**
 * Registro automático de los pagos con Apple Wallet.
 *
 * Lo llama un atajo de iOS disparado por la automatización "Transacción" (ver
 * README): cada vez que pagás con una tarjeta de Wallet, manda importe,
 * comercio y tarjeta por POST, y esta ruta lo registra como gasto.
 *
 * Cómo está pensada:
 *
 *  - **La respuesta es texto para leer en el iPhone.** El atajo la muestra
 *    como notificación, así que cada salida es una frase corta en castellano.
 *    El código de estado acompaña, pero Atajos no reintenta ni lo mira.
 *  - **Cada llamada autenticada deja una fila en `wallet_events`,** con cómo
 *    terminó, y cada tarjeta que llega queda en `wallet_cards`, donde el
 *    perfil la vincula a una cuenta. Las dos cosas son accesorias: si las
 *    tablas no existen todavía o la escritura falla, el pago sigue su curso.
 *    Las llamadas que no pasan el secreto no se registran: no hay de quién.
 *  - **Lo que no se puede registrar solo, se pregunta por Telegram.** Si la
 *    tarjeta no lleva a una cuenta clara, manda el gasto al chat del bot con
 *    los botones de cuenta. El tap lo termina el webhook de Telegram, que
 *    relee la línea citada sin que acá se guarde nada.
 *  - **Un pago repetido en segundos no se registra dos veces.** Atajos a veces
 *    dispara la misma automatización dos veces. Justo antes de escribir
 *    buscamos un gasto idéntico (cuenta, monto y comercio) de los últimos 90
 *    segundos. Es un control de buena fe, no atómico: dos disparos separados
 *    por menos de un viaje a la base podrían pasar los dos. Tampoco cubre el
 *    caso en que se pregunta la cuenta por Telegram: ahí llegarían dos
 *    preguntas, y basta con contestar una.
 */

const TITLE = "✅ Pago con Wallet registrado"

function reply(text: string, status = 200) {
  return new Response(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } })
}

/** Avisa por Telegram, si está configurado. Nunca tira. */
async function notify(text: string, extra: Record<string, unknown> = {}) {
  const chat = allowedChatId()
  if (!telegramConfigured() || !chat) return null
  return sendMessage(chat, text, extra)
}

/**
 * Manda el gasto al chat y, citándolo, los botones de cuenta. Devuelve false
 * si Telegram no está configurado o no respondió.
 */
async function askAccount(amount: number, merchant: string, card: string, options: Account[]) {
  const line = await notify(formatExpenseLine(amount, merchant))
  const messageId = line?.message_id
  if (typeof messageId !== "number") return false

  const cardText = card ? `la tarjeta “${card}”` : "una tarjeta sin nombre"
  const keyboard = await notify(`💳 Pago con Wallet desde ${cardText}. ¿A qué cuenta va?`, {
    reply_to_message_id: messageId,
    reply_markup: accountKeyboard(options),
  })
  return keyboard !== null
}

/** ¿Hay un gasto idéntico de hace instantes? Ante la duda, no bloquea. */
async function isDuplicate(supabase: BotClient, account: Account, amount: number, note: string) {
  const since = new Date(Date.now() - DUPLICATE_WINDOW_MS).toISOString()
  let query = supabase
    .from("transactions")
    .select("id")
    .eq("type", "expense")
    .eq("account_id", account.id)
    .eq("amount", amount)
    .gte("created_at", since)
    .limit(1)
  query = note ? query.eq("note", note) : query.is("note", null)

  const { data, error } = await query
  if (error) {
    console.error("[wallet] no pude buscar duplicados:", error.message)
    return false
  }
  return (data ?? []).length > 0
}

/**
 * Anota la tarjeta (o le actualiza el "visto por última vez") y devuelve la
 * cuenta con la que la vinculaste en el perfil, si hay. Nunca tira: sin la
 * tabla, el pago se resuelve por nombre como antes.
 */
async function touchCard(supabase: BotClient, card: string): Promise<string | null> {
  const name = card.trim().slice(0, MAX_CARD_NAME)
  const key = cardKey(name)
  if (!key) return null
  try {
    const { data, error } = await supabase
      .from("wallet_cards")
      .upsert(
        { name, name_key: key, last_seen_at: new Date().toISOString() },
        { onConflict: "user_id,name_key" }
      )
      .select("account_id")
      .single()
    if (error) {
      console.error("[wallet] no pude anotar la tarjeta:", error.message)
      return null
    }
    return data?.account_id ?? null
  } catch (error) {
    console.error("[wallet] no pude anotar la tarjeta:", error)
    return null
  }
}

/** Deja la llamada en la bitácora. Nunca tira. */
async function logEvent(supabase: BotClient, body: unknown, outcome: WalletOutcome) {
  try {
    const { error } = await supabase.from("wallet_events").insert(walletEventRow(body, outcome))
    if (error) console.error("[wallet] no pude escribir la bitácora:", error.message)
  } catch (error) {
    console.error("[wallet] no pude escribir la bitácora:", error)
  }
}

/** Todo lo que pasa después de autenticar y conectarse, hasta un resultado. */
async function handle(supabase: BotClient, accounts: Account[], body: unknown): Promise<WalletOutcome> {
  const payload = readWalletPayload(body)
  if (!payload) {
    // Lo que llegó, para poder corregir el atajo desde el teléfono.
    const seen = body && typeof body === "object" ? Object.keys(body).join(", ") || "nada" : "un cuerpo que no es JSON"
    return {
      status: "invalid",
      message: `❌ No llegó el importe. Recibí: ${seen}. El atajo tiene que mandar "amount".`,
      http: 400,
    }
  }

  const { merchant, card } = payload
  // Antes de leer el importe: una tarjeta que manda importes raros igual
  // tiene que aparecer en el perfil.
  const linkedAccountId = card ? await touchCard(supabase, card) : null

  const parsed = parseWalletAmount(payload.amount)
  const where = merchant ? ` en ${merchant}` : ""

  if (parsed.status === "negative") {
    return { status: "refund", message: `↩️ ${payload.amount}${where} es un reintegro: no lo registré como gasto.`, http: 200 }
  }
  if (parsed.status === "foreign") {
    const message = `⚠️ Pago en otra moneda (${payload.amount}${where}): no lo registré. Cargalo a mano con el tipo de cambio.`
    await notify(message)
    return { status: "foreign", message, http: 422 }
  }
  if (parsed.status === "invalid") {
    const message = `❌ No entiendo el importe “${payload.amount}”${where}. No lo registré.`
    await notify(message)
    return { status: "invalid", message, http: 400 }
  }

  const { amount, currency } = parsed

  // El vínculo del perfil gana sobre la variable de entorno; el campo
  // `account` del atajo, si vino, gana sobre los dos.
  const mapping = parseCardMapping(process.env.WALLET_CARD_ACCOUNTS)
  if (linkedAccountId) mapping.set(cardKey(card), linkedAccountId)
  const resolved = resolveWalletAccount(payload, accounts, mapping)

  if (resolved.status !== "ok") {
    // Si la moneda vino dicha, sólo tiene sentido ofrecer cuentas en esa moneda.
    const pool = resolved.status === "ambiguous" ? resolved.candidates : accounts
    const options = currency ? pool.filter((a) => a.currency === currency) : pool
    if (options.length > 0 && (await askAccount(amount, merchant, card, options))) {
      return {
        status: "asked",
        message: `💬 No sé a qué cuenta va “${card || "?"}”. Te pregunté por Telegram.`,
        http: 202,
        amount,
      }
    }
    return {
      status: "no_account",
      message: `❌ No encontré la cuenta de la tarjeta “${card || "?"}”. Vinculala en Yo → Pagos con Wallet o cargá el gasto a mano.`,
      http: 422,
      amount,
    }
  }

  const { account } = resolved
  if (currency && currency !== account.currency) {
    const message = `⚠️ El pago es en ${currency} y ${account.name} es en ${account.currency}: no lo registré.`
    await notify(message)
    return { status: "currency_mismatch", message, http: 422, amount, accountId: account.id }
  }

  // La categoría primero: puede tardar, y el chequeo de duplicados tiene que
  // quedar pegado al insert. Igual no es atómico; achica la ventana a un
  // viaje de ida y vuelta, que alcanza para los disparos dobles de Atajos.
  const category = await chooseExpenseCategory(supabase, merchant)

  if (await isDuplicate(supabase, account, amount, merchant)) {
    const message = `🔁 Ya había registrado ${formatCurrency(amount, account.currency)}${where} hace instantes: no lo dupliqué.`
    await notify(message)
    return { status: "duplicate", message, http: 200, amount, accountId: account.id }
  }

  const result = await writeExpense(supabase, account, amount, merchant, category)
  if (!result.ok) {
    const message = `❌ No pude registrar ${formatCurrency(amount, account.currency)}${where}.\n\n${result.error}`
    await notify(message)
    return { status: "failed", message, http: 422, amount, accountId: account.id }
  }

  await notify(
    formatRegistered({
      amount,
      account,
      category: result.category,
      note: merchant,
      balance: result.balance,
      title: TITLE,
    }),
    result.transactionId ? { reply_markup: txKeyboard(result.transactionId, "expense") } : {}
  )
  return {
    status: "registered",
    message: `✅ ${formatCurrency(amount, account.currency)}${where} · ${result.category} · ${account.name}`,
    http: 200,
    amount,
    accountId: account.id,
    transactionId: result.transactionId ?? undefined,
  }
}

export async function POST(request: Request) {
  // Sin secreto configurado la ruta queda apagada: es un endpoint público que
  // escribe en la base.
  const secret = process.env.WALLET_WEBHOOK_SECRET
  const auth = request.headers.get("authorization") ?? ""
  const given = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : ""
  if (!secret || !given || !sameSecret(given, secret)) {
    return reply("forbidden", 403)
  }

  const limited = enforceRateLimit(request, "wallet", 30)
  if (limited) return limited

  const body = await request.json().catch(() => null)

  let session: Awaited<ReturnType<typeof connect>>
  try {
    session = await connect()
  } catch (error) {
    console.error("[wallet] no pude leer las cuentas:", error)
    session = null
  }
  if (!session) {
    // Sin sesión tampoco hay bitácora: no hay con quién escribirla.
    const message = "❌ No me pude conectar a tu cuenta. El pago no quedó registrado."
    await notify(message)
    return reply(message, 503)
  }

  const { supabase, accounts } = session
  let outcome: WalletOutcome
  try {
    outcome = await handle(supabase, accounts, body)
  } catch (error) {
    console.error("[wallet] el pago falló:", error)
    outcome = {
      status: "failed",
      message: "❌ Algo se rompió de mi lado. El pago no quedó registrado.",
      http: 500,
    }
    await notify(outcome.message)
  }

  await logEvent(supabase, body, outcome)
  return reply(outcome.message, outcome.http)
}
