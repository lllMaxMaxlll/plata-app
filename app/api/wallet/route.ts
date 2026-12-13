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
  DUPLICATE_WINDOW_MS,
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

/** Compara el secreto sin cortar en el primer carácter distinto. */
function sameSecret(given: string, expected: string): boolean {
  const a = new TextEncoder().encode(given)
  const b = new TextEncoder().encode(expected)
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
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
  const payload = readWalletPayload(body)
  if (!payload) {
    // Lo que llegó, para poder corregir el atajo desde el teléfono.
    const seen = body && typeof body === "object" ? Object.keys(body).join(", ") || "nada" : "un cuerpo que no es JSON"
    return reply(`❌ No llegó el importe. Recibí: ${seen}. El atajo tiene que mandar "amount".`, 400)
  }

  const { merchant, card } = payload
  const parsed = parseWalletAmount(payload.amount)
  const where = merchant ? ` en ${merchant}` : ""

  if (parsed.status === "negative") {
    return reply(`↩️ ${payload.amount}${where} es un reintegro: no lo registré como gasto.`)
  }
  if (parsed.status === "foreign") {
    const text = `⚠️ Pago en otra moneda (${payload.amount}${where}): no lo registré. Cargalo a mano con el tipo de cambio.`
    await notify(text)
    return reply(text, 422)
  }
  if (parsed.status === "invalid") {
    const text = `❌ No entiendo el importe “${payload.amount}”${where}. No lo registré.`
    await notify(text)
    return reply(text, 400)
  }

  const { amount, currency } = parsed

  try {
    const session = await connect()
    if (!session) {
      const text = `❌ No me pude conectar a tu cuenta. El pago de ${payload.amount}${where} no quedó registrado.`
      await notify(text)
      return reply(text, 503)
    }
    const { supabase, accounts } = session

    const mapping = parseCardMapping(process.env.WALLET_CARD_ACCOUNTS)
    const resolved = resolveWalletAccount(payload, accounts, mapping)

    if (resolved.status !== "ok") {
      // Si la moneda vino dicha, sólo tiene sentido ofrecer cuentas en esa moneda.
      const pool = resolved.status === "ambiguous" ? resolved.candidates : accounts
      const options = currency ? pool.filter((a) => a.currency === currency) : pool
      if (options.length > 0 && (await askAccount(amount, merchant, card, options))) {
        return reply(`💬 No sé a qué cuenta va “${card || "?"}”. Te pregunté por Telegram.`, 202)
      }
      return reply(
        `❌ No encontré la cuenta de la tarjeta “${card || "?"}”. Agregala a WALLET_CARD_ACCOUNTS o cargá el gasto a mano.`,
        422
      )
    }

    const { account } = resolved
    if (currency && currency !== account.currency) {
      const text = `⚠️ El pago es en ${currency} y ${account.name} es en ${account.currency}: no lo registré.`
      await notify(text)
      return reply(text, 422)
    }

    // La categoría primero: puede tardar, y el chequeo de duplicados tiene que
    // quedar pegado al insert. Igual no es atómico; achica la ventana a un
    // viaje de ida y vuelta, que alcanza para los disparos dobles de Atajos.
    const category = await chooseExpenseCategory(supabase, merchant)

    if (await isDuplicate(supabase, account, amount, merchant)) {
      const text = `🔁 Ya había registrado ${formatCurrency(amount, account.currency)}${where} hace instantes: no lo dupliqué.`
      await notify(text)
      return reply(text)
    }

    const result = await writeExpense(supabase, account, amount, merchant, category)
    if (!result.ok) {
      const text = `❌ No pude registrar ${formatCurrency(amount, account.currency)}${where}.\n\n${result.error}`
      await notify(text)
      return reply(text, 422)
    }

    await notify(
      formatRegistered({
        amount,
        account,
        category: result.category,
        note: merchant,
        balance: result.balance,
        title: TITLE,
      })
    )
    return reply(
      `✅ ${formatCurrency(amount, account.currency)}${where} · ${result.category} · ${account.name}`
    )
  } catch (error) {
    console.error("[wallet] el pago falló:", error)
    const text = `❌ Algo se rompió de mi lado. El pago de ${payload.amount}${where} no quedó registrado.`
    await notify(text)
    return reply(text, 500)
  }
}
