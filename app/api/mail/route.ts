import { NextResponse } from "next/server"
import { chooseExpenseCategory, connect, type BotClient } from "@/lib/bot-session"
import { formatCurrency, type Account } from "@/lib/finance-data"
import { readMailEvents, formatWhen, MAX_MAIL_EVENTS, type MailEvent } from "@/lib/mail-movements"
import { askMovement, resolveMovement, toMovement } from "@/lib/mail-session"
import { sameSecret } from "@/lib/secret"
import { enforceRateLimit } from "@/lib/server-api"
import { allowedChatId, sendMessage } from "@/lib/telegram-api"
import { txKeyboard } from "@/lib/tx-actions"
import { resolveWalletAccount } from "@/lib/wallet"

/**
 * Recibe los movimientos que el agente de la notebook lee del correo.
 *
 *  - **Mandar dos veces el mismo correo no hace nada.** La fila de
 *    `mail_movements` se inserta antes que nada y es única por correo.
 *  - **Un gasto con comercio y cuenta conocidos se registra solo.** Todo lo
 *    demás se pregunta por Telegram: una transferencia de ARQ no dice a qué
 *    cuenta fue, y un ingreso no dice de qué es.
 *  - **Lo que no se pudo preguntar queda pendiente** y se vuelve a intentar en
 *    el próximo pedido, incluso si viene sin correos nuevos.
 */

type EventResult = { external_id: string; status: "registered" | "asked" | "pending" | "duplicate" }

async function ingest(supabase: BotClient, accounts: Account[], event: MailEvent): Promise<EventResult> {
  const done = (status: EventResult["status"]): EventResult => ({ external_id: event.externalId, status })

  const resolved = event.account
    ? resolveWalletAccount({ card: "", account: event.account }, accounts, new Map())
    : null
  // Una cuenta en otra moneda no sirve: mejor preguntar.
  const account =
    resolved?.status === "ok" && resolved.account.currency === event.currency ? resolved.account : null
  // Sin la cuenta de origen, los botones de una transferencia no tendrían de
  // dónde sacar la plata: es un error de configuración del agente.
  if (!account && event.kind !== "expense") {
    throw new Error(`la cuenta “${event.account}” no existe en ${event.currency}`)
  }

  const category =
    event.kind === "expense" ? event.category || (await chooseExpenseCategory(supabase, event.note)) : null

  const { data: row, error } = await supabase
    .from("mail_movements")
    .insert({
      external_id: event.externalId,
      source: event.source,
      kind: event.kind,
      amount: event.amount,
      currency: event.currency,
      occurred_at: event.occurredAt,
      note: event.note || null,
      account_id: account?.id ?? null,
      category,
    })
    .select("*")
    .single()
  if (error?.code === "23505") return done("duplicate")
  if (error || !row) throw new Error(error?.message ?? "no se guardó el movimiento")

  const movement = toMovement(row)
  let reason = ""
  if (event.kind === "expense" && account && category) {
    const result = await resolveMovement(supabase, row.id, "expense", account.id, category)
    if (result.ok) {
      const chat = allowedChatId()
      if (chat) {
        await sendMessage(
          chat,
          `✅ ${formatCurrency(event.amount, event.currency)} · ${event.note}\n${category} · ${account.name} · ${formatWhen(event.occurredAt)}`,
          { reply_markup: txKeyboard(result.transactionId, "expense") }
        )
      }
      return done("registered")
    }
    reason = `⚠️ No lo registré: ${result.error}`
  }
  return done((await askMovement(supabase, movement, accounts, reason)) ? "asked" : "pending")
}

/** Vuelve a preguntar lo que quedó sin preguntar. */
async function askLeftovers(supabase: BotClient, accounts: Account[], limit: number) {
  if (limit <= 0) return
  const { data } = await supabase
    .from("mail_movements")
    .select("*")
    .eq("status", "pending")
    .is("asked_at", null)
    .order("occurred_at")
    .limit(limit)
  for (const row of data ?? []) {
    if (!(await askMovement(supabase, toMovement(row), accounts))) return
  }
}

export async function POST(request: Request) {
  const secret = process.env.MAIL_INGEST_SECRET
  const auth = request.headers.get("authorization") ?? ""
  const given = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length).trim() : ""
  if (!secret || !given || !sameSecret(given, secret)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 })
  }

  const limited = enforceRateLimit(request, "mail", 30)
  if (limited) return limited

  const events = readMailEvents(await request.json().catch(() => null))
  if (!events) {
    return NextResponse.json({ error: `se esperaba {events: [...]}, hasta ${MAX_MAIL_EVENTS}` }, { status: 400 })
  }

  try {
    const session = await connect()
    if (!session) return NextResponse.json({ error: "no me pude conectar a la cuenta" }, { status: 503 })
    const { supabase, accounts } = session

    // De a uno y en orden: el saldo de cada paso depende del anterior.
    const results: EventResult[] = []
    for (const event of events) results.push(await ingest(supabase, accounts, event))
    await askLeftovers(supabase, accounts, MAX_MAIL_EVENTS - events.length)
    return NextResponse.json({ results })
  } catch (error) {
    // El agente reintenta la tanda entera; lo ya guardado vuelve como duplicado.
    console.error("[mail] la tanda falló:", error)
    return NextResponse.json({ error: error instanceof Error ? error.message : "falló" }, { status: 500 })
  }
}
