/**
 * Lo que se puede razonar sin red de los movimientos que llegan por correo:
 * validar lo que manda el agente, armar los botones y leer los toques.
 *
 * A diferencia del bot de gastos, acá sí hay estado: la fila de
 * `mail_movements`. El botón lleva su id y nada más, así que un toque viejo o
 * repetido encuentra la fila ya resuelta en vez de cargar otra vez.
 */

import { MAX_NOTE_LENGTH } from "./categorize.ts"
import { MAX_AMOUNT } from "./expense-message.ts"
import { formatCurrency, type Account, type Currency } from "./finance-data.ts"
import { MAX_CALLBACK_BYTES, type InlineKeyboard } from "./telegram.ts"

export type MailKind = "transfer" | "expense" | "income"

/** Lo que manda el agente por cada correo, ya validado. */
export interface MailEvent {
  externalId: string
  source: string
  kind: MailKind
  amount: number
  currency: Currency
  occurredAt: string
  note: string
  /** Nombre de la cuenta según el correo; vacío si no lo dice. */
  account: string
  /** Categoría sugerida; vacío para que la elija la app. */
  category: string
}

/** Una fila pendiente, con lo que hace falta para preguntar. */
export interface MailMovement {
  id: string
  source: string
  kind: MailKind
  amount: number
  currency: Currency
  occurredAt: string
  note: string | null
  accountId: string | null
}

/**
 * Correos por pedido. Cada uno cuesta varias llamadas a Supabase y Telegram, y
 * un Worker tiene un tope de subrequests: el agente manda tandas.
 */
export const MAX_MAIL_EVENTS = 5

export function readMailEvents(body: unknown): MailEvent[] | null {
  const list = (body as { events?: unknown } | null)?.events
  if (!Array.isArray(list) || list.length > MAX_MAIL_EVENTS) return null
  const events = list.map(readEvent)
  return events.every((e): e is MailEvent => e !== null) ? events : null
}

function readEvent(value: unknown): MailEvent | null {
  if (!value || typeof value !== "object") return null
  const v = value as Record<string, unknown>
  const text = (key: string) => (typeof v[key] === "string" ? (v[key] as string).trim() : "")

  const externalId = text("external_id")
  const source = text("source")
  const kind = text("kind")
  const currency = text("currency")
  const occurredAt = new Date(text("occurred_at"))
  const amount = typeof v.amount === "number" ? Math.round(v.amount * 100) / 100 : NaN

  if (!externalId || externalId.length > 300 || !source || source.length > 40) return null
  if (kind !== "transfer" && kind !== "expense" && kind !== "income") return null
  if (currency !== "ARS" && currency !== "USD") return null
  if (Number.isNaN(occurredAt.getTime())) return null
  if (!(amount > 0) || amount > MAX_AMOUNT) return null

  return {
    externalId,
    source,
    kind,
    amount,
    currency,
    occurredAt: occurredAt.toISOString(),
    note: text("note").slice(0, MAX_NOTE_LENGTH),
    account: text("account"),
    category: text("category").slice(0, 100),
  }
}

// ---------------------------------------------------------------------------
// Botones
// ---------------------------------------------------------------------------

/** Prefijo del `callback_data`: `m:<id>:<acción>[:<argumento>]`. */
export const MAIL_CALLBACK = "m:"

export type MailAction =
  /** Transferencia desde la cuenta del correo hacia `arg`. */
  | "to"
  /** Transferencia desde `arg` hacia la cuenta del correo. */
  | "from"
  /** Gasto con la categoría `arg`. */
  | "exp"
  /** Ingreso con la categoría `arg`. */
  | "inc"
  /** Gasto con comercio conocido, pagado con la cuenta `arg`. */
  | "acc"
  /** Mostrar las categorías de gasto. */
  | "cats"
  /** Volver a los botones iniciales. */
  | "back"
  | "skip"

const ACTIONS: readonly MailAction[] = ["to", "from", "exp", "inc", "acc", "cats", "back", "skip"]
const NEEDS_ARG: readonly MailAction[] = ["to", "from", "exp", "inc", "acc"]

export interface MailChoice {
  id: string
  action: MailAction
  arg: string
}

export function readMailChoice(data: string): MailChoice | null {
  const match = /^m:([0-9a-f]{12}):([a-z]+)(?::(.+))?$/.exec(data)
  if (!match) return null
  const action = ACTIONS.find((a) => a === match[2])
  const arg = match[3] ?? ""
  if (!action || (NEEDS_ARG.includes(action) && !arg)) return null
  return { id: match[1], action, arg }
}

type Button = { text: string; callback_data: string }

function button(text: string, id: string, action: MailAction, arg = ""): Button {
  return { text, callback_data: `${MAIL_CALLBACK}${id}:${action}${arg ? `:${arg}` : ""}` }
}

/** Telegram rechaza el mensaje entero si un `callback_data` se pasa. */
const fits = (b: Button) => new TextEncoder().encode(b.callback_data).length <= MAX_CALLBACK_BYTES

function inPairs(buttons: Button[]): Button[][] {
  const rows: Button[][] = []
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2))
  return rows
}

export function mailKeyboard(
  movement: Pick<MailMovement, "id" | "kind" | "currency" | "accountId">,
  accounts: Account[],
  incomeCategories: string[]
): InlineKeyboard {
  const { id, kind, currency, accountId } = movement
  const usable = accounts.filter((a) => a.currency === currency)
  const others = usable.filter((a) => a.id !== accountId)
  const skip = [button("🚫 Ignorar", id, "skip")]

  let rows: Button[][]
  if (kind === "transfer") {
    rows = [
      ...inPairs(others.map((a) => button(`→ ${a.name}`, id, "to", a.id)).filter(fits)),
      [button("🧾 Fue un gasto", id, "cats")],
    ]
  } else if (kind === "income") {
    rows = [
      ...inPairs(incomeCategories.map((c) => button(c, id, "inc", c)).filter(fits)),
      ...inPairs(others.map((a) => button(`Desde ${a.name}`, id, "from", a.id)).filter(fits)),
    ]
  } else {
    // La cuenta del correo primero: es la más probable, y tocarla sirve de reintento.
    const ordered = [...usable.filter((a) => a.id === accountId), ...others]
    rows = inPairs(ordered.map((a) => button(`Con ${a.name}`, id, "acc", a.id)).filter(fits))
  }
  return { inline_keyboard: [...rows, skip] }
}

export function mailCategoryKeyboard(id: string, categories: string[]): InlineKeyboard {
  return {
    inline_keyboard: [
      ...inPairs(categories.map((c) => button(c, id, "exp", c)).filter(fits)),
      [button("← Volver", id, "back")],
    ],
  }
}

// ---------------------------------------------------------------------------
// Textos
// ---------------------------------------------------------------------------

/** Fecha y hora de Argentina: el Worker corre en UTC. */
export function formatWhen(iso: string): string {
  return new Intl.DateTimeFormat("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso))
}

export function mailQuestion(movement: MailMovement, accounts: Account[], reason = ""): string {
  const { kind, amount, currency, occurredAt, note, source, accountId } = movement
  const money = formatCurrency(amount, currency)
  const account = accounts.find((a) => a.id === accountId)?.name
  const when = formatWhen(occurredAt)

  const head =
    kind === "transfer"
      ? `📤 ${money} salieron de ${account ?? source}${note ? ` · ${note}` : ""}`
      : kind === "income"
        ? `📥 ${money} entraron a ${account ?? source}`
        : `🧾 ${money}${note ? ` · ${note}` : ""}`
  const ask =
    kind === "transfer" ? "¿A dónde fueron?" : kind === "income" ? "¿De qué son?" : "¿Con qué cuenta lo registro?"

  return [head, when, reason ? `\n${reason}` : null, "", ask].filter((l) => l !== null).join("\n")
}
