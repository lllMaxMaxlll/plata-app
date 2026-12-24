import { chooseExpenseCategory, type BotClient } from "@/lib/bot-session"
import { formatCurrency, type Account } from "@/lib/finance-data"
import {
  mailCategoryKeyboard,
  mailKeyboard,
  mailQuestion,
  type MailChoice,
  type MailMovement,
} from "@/lib/mail-movements"
import { allowedChatId, callTelegram, sendMessage, telegramConfigured } from "@/lib/telegram-api"
import { txKeyboard } from "@/lib/tx-actions"
import type { Database } from "@/lib/database.types"

/**
 * La parte con red de los movimientos por correo, compartida entre `/api/mail`
 * (que los recibe) y el webhook de Telegram (que trae los toques).
 */

type Row = Database["public"]["Tables"]["mail_movements"]["Row"]

/** La categoría que la app usa para toda transferencia. */
const TRANSFER_CATEGORY = "Transferencia"

export function toMovement(row: Row): MailMovement {
  return {
    id: row.id,
    source: row.source,
    kind: row.kind,
    amount: Number(row.amount),
    currency: row.currency,
    occurredAt: row.occurred_at,
    note: row.note,
    accountId: row.account_id,
  }
}

async function categories(supabase: BotClient, type: "income" | "expense"): Promise<string[]> {
  const { data, error } = await supabase.from("categories").select("name").eq("type", type).order("name")
  if (error) throw new Error(`no se pudieron leer las categorías: ${error.message}`)
  return (data ?? []).map((row) => row.name)
}

/** Pregunta por Telegram. Si no sale, `asked_at` queda en null y se reintenta. */
export async function askMovement(
  supabase: BotClient,
  movement: MailMovement,
  accounts: Account[],
  reason = ""
): Promise<boolean> {
  const chat = allowedChatId()
  if (!telegramConfigured() || !chat) return false

  const income = movement.kind === "income" ? await categories(supabase, "income") : []
  const sent = await sendMessage(chat, mailQuestion(movement, accounts, reason), {
    reply_markup: mailKeyboard(movement, accounts, income),
  })
  if (!sent) return false

  const { error } = await supabase
    .from("mail_movements")
    .update({ asked_at: new Date().toISOString() })
    .eq("id", movement.id)
  if (error) console.error("[mail] no pude marcar la pregunta:", error.message)
  return true
}

export type Resolution = { ok: true; transactionId: string } | { ok: false; error: string }

export async function resolveMovement(
  supabase: BotClient,
  id: string,
  type: "income" | "expense" | "transfer",
  accountId: string,
  category: string,
  toAccountId?: string
): Promise<Resolution> {
  const { data, error } = await supabase.rpc("resolve_mail_movement", {
    p_id: id,
    p_type: type,
    p_account_id: accountId,
    p_category: category,
    p_to_account_id: toAccountId,
  })
  if (error) {
    console.error("[mail] resolve_mail_movement falló:", error.message)
    return { ok: false, error: error.message }
  }
  return { ok: true, transactionId: data.id }
}

/** Un toque en los botones de un movimiento. */
export async function handleMailChoice(
  supabase: BotClient,
  accounts: Account[],
  chatId: number,
  messageId: number | undefined,
  choice: MailChoice
): Promise<void> {
  const show = (text: string, keyboard?: unknown) => {
    const extra = keyboard ? { reply_markup: keyboard } : {}
    return messageId
      ? callTelegram("editMessageText", { chat_id: chatId, message_id: messageId, text, ...extra })
      : sendMessage(chatId, text, extra)
  }

  const { data: row, error } = await supabase
    .from("mail_movements")
    .select("*")
    .eq("id", choice.id)
    .maybeSingle()
  if (error) {
    // Sin tocar los botones: se puede volver a intentar.
    await sendMessage(chatId, "❌ No pude leer ese movimiento. Probá de nuevo en un rato.")
    return
  }
  if (!row) {
    await show("❌ Ese movimiento ya no existe.")
    return
  }
  const movement = toMovement(row)
  const money = formatCurrency(movement.amount, movement.currency)
  if (row.status !== "pending") {
    await show(`${row.status === "registered" ? "✅ Ya estaba registrado" : "🚫 Ya estaba ignorado"}: ${money}`)
    return
  }

  const again = async (reason = "") => {
    const income = movement.kind === "income" ? await categories(supabase, "income") : []
    await show(mailQuestion(movement, accounts, reason), mailKeyboard(movement, accounts, income))
  }

  if (choice.action === "back") return again()

  if (choice.action === "cats") {
    const names = await categories(supabase, "expense")
    await show(`🧾 ${money}: ¿en qué categoría?`, mailCategoryKeyboard(movement.id, names))
    return
  }

  if (choice.action === "skip") {
    const { error: skipError } = await supabase
      .from("mail_movements")
      .update({ status: "ignored" })
      .eq("id", movement.id)
      .eq("status", "pending")
    if (skipError) return again("❌ No pude ignorarlo.")
    await show(`🚫 Ignorado: ${money}`)
    return
  }

  // Las acciones que registran. `own` es la cuenta que dedujimos del correo.
  const own = movement.accountId
  const picked = accounts.find((a) => a.id === choice.arg)
  const name = (id: string) => accounts.find((a) => a.id === id)?.name ?? "?"
  let result: Resolution
  let summary: string
  let type: "income" | "expense" | "transfer" = "transfer"

  if (choice.action === "acc" && picked) {
    const category = row.category ?? (await chooseExpenseCategory(supabase, movement.note ?? ""))
    type = "expense"
    result = await resolveMovement(supabase, movement.id, type, picked.id, category)
    summary = `${category} · ${picked.name}`
  } else if (choice.action === "to" && picked && own) {
    result = await resolveMovement(supabase, movement.id, "transfer", own, TRANSFER_CATEGORY, picked.id)
    summary = `${name(own)} → ${picked.name}`
  } else if (choice.action === "from" && picked && own) {
    result = await resolveMovement(supabase, movement.id, "transfer", picked.id, TRANSFER_CATEGORY, own)
    summary = `${picked.name} → ${name(own)}`
  } else if ((choice.action === "exp" || choice.action === "inc") && own) {
    type = choice.action === "exp" ? "expense" : "income"
    result = await resolveMovement(supabase, movement.id, type, own, choice.arg)
    summary = `${choice.arg} · ${name(own)}`
  } else {
    return again("❌ Esa cuenta ya no existe.")
  }

  if (!result.ok) return again(`❌ ${result.error}`)
  await show(`✅ ${money} · ${summary}`, txKeyboard(result.transactionId, type))
}
