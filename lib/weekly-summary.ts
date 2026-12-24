import { addDays, argentinaDay, weekday } from "./argentina-time.ts"
import { topCategories } from "./bot-questions.ts"
import { isInvestmentMove, isSpending } from "./cash-flow.ts"
import { normalizeText } from "./categorize.ts"
import { formatCurrency, type DueItem, type Transaction } from "./finance-data.ts"
import { median } from "./payday.ts"
import { detectSubscriptions } from "./subscriptions.ts"

const WEEKS_TO_COMPARE = 8

/** Desde cuándo hay que leer movimientos para armar el resumen. */
export function weeklySummaryStart(today: string): string {
  return addDays(today, -7 * (WEEKS_TO_COMPARE + 1))
}

/** El resumen del domingo: la semana contra lo habitual y lo que viene. */
export function weeklySummary(transactions: Transaction[], dueItems: DueItem[], fixedCategories: string[], today: string): string {
  const monday = addDays(today, -weekday(today))
  const oldest = addDays(monday, -7 * WEEKS_TO_COMPARE)
  const inPesos = (tx: Transaction) => (tx.currency ?? "ARS") === "ARS"
  const total = (list: Transaction[]) => list.filter(inPesos).reduce((sum, tx) => sum + tx.amount, 0)

  const dated = transactions.map((tx) => ({ tx, day: argentinaDay(tx.date) }))
  const week = dated.filter(({ day }) => day >= monday && day <= today).map(({ tx }) => tx)
  const spent = week.filter(isSpending)
  const before = dated.filter(({ tx, day }) => day >= oldest && day < monday && isSpending(tx))

  const lines = [`📊 Tu semana: ${formatCurrency(total(spent), "ARS")}`]

  // Sin los fijos y con la mediana: la semana del alquiler no es una semana típica.
  // Sólo cuentan las semanas desde que hay historial; una sin gastos sí cuenta.
  const fixedNames = new Set(fixedCategories.map(normalizeText))
  const variable = (list: Transaction[]) => total(list.filter((tx) => !fixedNames.has(normalizeText(tx.category))))
  const first = before.map(({ day }) => day).sort()[0]
  if (first) {
    const weeks: number[] = []
    for (let start = addDays(first, -weekday(first)); start < monday; start = addDays(start, 7)) {
      const end = addDays(start, 7)
      weeks.push(variable(before.filter(({ day }) => day >= start && day < end).map(({ tx }) => tx)))
    }
    const typical = median(weeks)
    if (typical > 0) {
      const change = Math.round((variable(spent) / typical - 1) * 100)
      const compared = change === 0 ? "igual que" : `${Math.abs(change)}% ${change > 0 ? "más" : "menos"} que`
      lines.push(`Sin contar los fijos, ${compared} una semana típica (${formatCurrency(typical, "ARS")}).`)
    }
  }
  const top = topCategories(spent, 4)
  if (top.length) lines.push("", ...top)

  const dollars = spent.filter((tx) => !inPesos(tx)).reduce((sum, tx) => sum + tx.amount, 0)
  if (dollars > 0) lines.push(`• En dólares: ${formatCurrency(dollars, "USD")}`)
  const invested = week
    .filter((tx) => tx.type === "expense" && isInvestmentMove(tx) && !inPesos(tx))
    .reduce((sum, tx) => sum + tx.amount, 0)
  if (invested > 0) lines.push("", `📈 Invertiste ${formatCurrency(invested, "USD")}.`)

  const raised = detectSubscriptions(transactions, today).filter((s) => s.increase !== null && s.lastDay >= monday)
  if (raised.length) {
    lines.push("", "🔺 Subieron:", ...raised.map((s) =>
      `• ${s.name}: ${formatCurrency(s.amount, s.currency)} (+${Math.round(s.increase! * 100)}%)`))
  }

  const nextWeek = addDays(today, 7)
  const coming = dueItems
    .filter((item) => item.status === "pending" && item.dueDate <= nextWeek)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
  if (coming.length) {
    lines.push("", "📅 Para esta semana:", ...coming.map((item) => {
      const [, month, day] = item.dueDate.split("-")
      return `• ${item.title}: ${formatCurrency(item.amount, item.currency)}, ${item.dueDate < today ? "vencido el" : "vence el"} ${day}/${month}`
    }))
  }
  return lines.join("\n")
}
