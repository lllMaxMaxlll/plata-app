import { formatCurrency, type Transaction } from "./finance-data.ts"
import { MAX_CALLBACK_BYTES, type InlineKeyboard } from "./telegram.ts"

/**
 * Los botones que acompañan a cada movimiento que registra el bot: deshacerlo o
 * cambiarle la categoría. Todo lo que hace falta va en el `callback_data`
 * (`t:<id>:<acción>[:<categoría>]`), así que el bot sigue sin guardar estado.
 */

export const TX_CALLBACK = "t:"

export type TxAction = "ask" | "undo" | "cats" | "back" | "c"

export interface TxChoice {
  id: string
  action: TxAction
  category: string
}

const ACTIONS: readonly TxAction[] = ["ask", "undo", "cats", "back", "c"]

export function readTxChoice(data: string): TxChoice | null {
  const match = /^t:([\w-]{1,40}):([a-z]+)(?::(.+))?$/.exec(data)
  const action = ACTIONS.find((a) => a === match?.[2])
  if (!match || !action || (action === "c" && !match[3])) return null
  return { id: match[1], action, category: match[3] ?? "" }
}

const button = (text: string, id: string, action: TxAction, category = "") => ({
  text,
  callback_data: `${TX_CALLBACK}${id}:${action}${category ? `:${category}` : ""}`,
})

export function txKeyboard(id: string, type: Transaction["type"]): InlineKeyboard {
  const row = [button("↩️ Deshacer", id, "ask")]
  if (type !== "transfer") row.push(button("🏷️ Categoría", id, "cats"))
  return { inline_keyboard: [row] }
}

/** Deshacer pide confirmación: los botones de un mensaje viejo siguen vivos. */
export function undoKeyboard(id: string): InlineKeyboard {
  return { inline_keyboard: [[button("Sí, borrar", id, "undo"), button("No", id, "back")]] }
}

export function categoryKeyboard(id: string, categories: string[]): InlineKeyboard {
  const fits = categories
    .map((name) => button(name, id, "c", name))
    .filter((b) => new TextEncoder().encode(b.callback_data).length <= MAX_CALLBACK_BYTES)
  const rows = []
  for (let i = 0; i < fits.length; i += 2) rows.push(fits.slice(i, i + 2))
  return { inline_keyboard: [...rows, [button("← Volver", id, "back")]] }
}

export function describeTx(tx: Transaction, accountName: (id?: string) => string): string {
  const money = formatCurrency(tx.amount, tx.currency ?? "ARS")
  const where =
    tx.type === "transfer"
      ? `${accountName(tx.accountId)} → ${accountName(tx.toAccountId)}`
      : `${tx.category} · ${accountName(tx.accountId)}`
  return `✅ ${money}${tx.note ? ` · ${tx.note}` : ""}\n${where}`
}
