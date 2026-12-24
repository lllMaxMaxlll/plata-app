import { argentinaClock, argentinaDay } from "./argentina-time.ts"
import { isEarning, isInvestmentMove, isSpending } from "./cash-flow.ts"
import { normalizeText } from "./categorize.ts"
import { formatCurrency, type Account, type Currency, type Transaction } from "./finance-data.ts"
import { parseDateRange, stripTemporalPhrases, type DateRange } from "./semantic-search.ts"

/**
 * Preguntas al bot: "cuánto llevo en comida", "cuánto gasté ayer", "cuánto tengo".
 *
 * Todo sale de sumar movimientos reales. No interviene ningún modelo: si no
 * encuentra nada lo dice, en vez de contestar un número que no se puede chequear.
 */

const BALANCE = /\b(tengo|saldo|saldos)\b/
const INCOME = /\b(cobre|gane|ingres\w*|entro|entraron)\b/

/** Lo que arma la pregunta y no dice de qué se está preguntando. */
const FILLER = new Set(
  ("cuanto cuanta cuantos cuantas cuando cual que donde en de del el la los las un una mi mis me a al con por para y " +
    "llevo llevamos gaste gasto gastos gastado gastando vengo hice puse pague se fue fueron plata dinero total " +
    "cobre gane ingreso ingresos ingrese entro entraron este esta estos estas mes semana ano tengo saldo mostrame busca buscar").split(" ")
)

/** En los registros del vehículo la nafta se anota sola como "Fuel". */
const ALIASES: Record<string, string[]> = { nafta: ["nafta", "fuel", "combustible"], combustible: ["nafta", "fuel", "combustible"] }

export interface BotQuestion {
  kind: "balance" | "movements"
  income: boolean
  range: DateRange
  topic: string[]
}

export function readQuestion(text: string, now: Date): BotQuestion {
  // El parser de fechas usa la hora local: le damos el mediodía del día argentino.
  const [year, month, day] = argentinaClock(now).date.split("-").map(Number)
  const local = new Date(year, month - 1, day, 12)
  const plain = normalizeText(text)
  const range = parseDateRange(text, local) ?? parseDateRange("este mes", local)!
  const topic = normalizeText(stripTemporalPhrases(text))
    .split(/[^\p{L}\d]+/u)
    .filter((word) => word.length > 1 && !FILLER.has(word))
  return { kind: BALANCE.test(plain) && topic.length === 0 ? "balance" : "movements", income: INCOME.test(plain), range, topic }
}

export function answerBalance(accounts: Account[]): string {
  const lines = accounts
    .filter((a) => a.balance !== 0)
    .sort((a, b) => a.currency.localeCompare(b.currency) || b.balance - a.balance)
    .map((a) => `• ${a.name}: ${formatCurrency(a.balance, a.currency)}`)
  return lines.length ? `💰 Tenés\n\n${lines.join("\n")}` : "No tenés saldo en ninguna cuenta."
}

function sumByCurrency(list: Transaction[]): [Currency, number][] {
  const sums = new Map<Currency, number>()
  for (const tx of list) sums.set(tx.currency ?? "ARS", (sums.get(tx.currency ?? "ARS") ?? 0) + tx.amount)
  return [...sums].sort(([a], [b]) => a.localeCompare(b))
}

const money = (list: Transaction[]) =>
  sumByCurrency(list).map(([currency, total]) => formatCurrency(total, currency)).join(" + ")

/** Las categorías con más gasto, sólo en pesos: mezclar monedas no ordena nada. */
export function topCategories(list: Transaction[], limit: number): string[] {
  const totals = new Map<string, number>()
  for (const tx of list) {
    if ((tx.currency ?? "ARS") === "ARS") totals.set(tx.category, (totals.get(tx.category) ?? 0) + tx.amount)
  }
  return [...totals]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, total]) => `• ${name}: ${formatCurrency(total, "ARS")}`)
}

export function answerMovements(question: BotQuestion, transactions: Transaction[]): string {
  const { range, topic, income } = question
  const inRange = transactions.filter((tx) => {
    const day = argentinaDay(tx.date)
    return day >= range.from && day <= range.to
  })
  const kind = inRange.filter(income ? isEarning : isSpending)
  const title = `${range.label.charAt(0).toUpperCase()}${range.label.slice(1)}`

  if (topic.length === 0) {
    if (kind.length === 0) return `${title}: no hay ${income ? "ingresos" : "gastos"} anotados.`
    const invested = income ? [] : inRange.filter((tx) => tx.type === "expense" && isInvestmentMove(tx))
    return [
      `${income ? "📥" : "🧾"} ${title}: ${money(kind)}`,
      `${kind.length} ${kind.length === 1 ? "movimiento" : "movimientos"}`,
      "",
      ...topCategories(kind, 5),
      ...(invested.length ? ["", `Aparte, invertiste ${money(invested)}.`] : []),
    ].join("\n")
  }

  // Si nombra una categoría, manda la categoría; si no, se busca en la nota.
  const words = topic.map((word) => ALIASES[word] ?? [word])
  const includesAll = (text: string) => words.every((options) => options.some((w) => normalizeText(text).includes(w)))
  const byCategory = kind.filter((tx) => includesAll(tx.category))
  const found = byCategory.length > 0 ? byCategory : kind.filter((tx) => includesAll(`${tx.note ?? ""} ${tx.category}`))

  const name = byCategory[0]?.category.trim() ?? topic.join(" ")
  if (found.length === 0) return `No encontré nada de “${topic.join(" ")}” en ${range.label}.`

  const latest = [...found].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3)
  return [
    `${income ? "📥" : "🧾"} ${name}, ${range.label}: ${money(found)}`,
    `${found.length} ${found.length === 1 ? "movimiento" : "movimientos"}. ${found.length > 3 ? "Los últimos:" : ""}`.trim(),
    "",
    ...latest.map((tx) => {
      const [, month, day] = argentinaDay(tx.date).split("-")
      return `• ${day}/${month} ${formatCurrency(tx.amount, tx.currency ?? "ARS")}${tx.note ? ` · ${tx.note}` : ""}`
    }),
  ].join("\n")
}
