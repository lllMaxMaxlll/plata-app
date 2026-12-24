import { argentinaDay, addDays } from "./argentina-time.ts"
import { isSpending } from "./cash-flow.ts"
import { normalizeText } from "./categorize.ts"
import { formatCurrency, type Transaction } from "./finance-data.ts"

/** El plan que manda el bot cuando entra el sueldo. */

const SALARY = new Set(["salario", "sueldo"])

/** Hasta cuántos días después de cobrar todavía tiene sentido mandarlo. */
const FRESH_DAYS = 2
/** Meses completos que se miran para saber qué es lo típico. */
const MONTHS = 3
/** Un aguinaldo o un bono no abre el mes: tiene que parecerse al sueldo de siempre. */
const MIN_SHARE = 0.6
const WEEKS_PER_MONTH = 30.4 / 7

export function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/** Desde cuándo hay que leer movimientos: seis meses, para conocer el sueldo típico. */
export function paydayHistoryStart(today: string): string {
  return addDays(today, -190)
}

const inPesos = (tx: Transaction) => (tx.currency ?? "ARS") === "ARS"

/** El sueldo que acaba de entrar, si entró uno. */
export function findPayday(transactions: Transaction[], today: string): Transaction | null {
  const salaries = transactions
    .filter((tx) => tx.type === "income" && inPesos(tx) && SALARY.has(normalizeText(tx.category)))
    .sort((a, b) => b.date.localeCompare(a.date))
  const [latest, ...previous] = salaries
  if (!latest || argentinaDay(latest.date) < addDays(today, -FRESH_DAYS)) return null
  return latest.amount >= MIN_SHARE * median(previous.map((tx) => tx.amount)) ? latest : null
}

/** Lo típico de un mes: la mediana de los últimos meses completos. */
export function typicalMonth(transactions: Transaction[], fixedCategories: string[], today: string) {
  const fixedNames = new Set(fixedCategories.map(normalizeText))
  const thisMonth = today.slice(0, 7)
  const months = new Map<string, { fixed: number; rest: number }>()
  for (const tx of transactions) {
    const month = argentinaDay(tx.date).slice(0, 7)
    if (month >= thisMonth || !inPesos(tx) || !isSpending(tx)) continue
    const sums = months.get(month) ?? { fixed: 0, rest: 0 }
    sums[fixedNames.has(normalizeText(tx.category)) ? "fixed" : "rest"] += tx.amount
    months.set(month, sums)
  }
  const last = [...months].sort(([a], [b]) => b.localeCompare(a)).slice(0, MONTHS).map(([, sums]) => sums)
  return { months: last.length, fixed: median(last.map((m) => m.fixed)), rest: median(last.map((m) => m.rest)) }
}

export function paydayMessage(
  salary: Transaction,
  transactions: Transaction[],
  fixedCategories: string[],
  exchangeRate: number | null,
  today: string
): string {
  const { months, fixed, rest } = typicalMonth(transactions, fixedCategories, today)
  const lines = [`💵 Entró tu sueldo: ${formatCurrency(salary.amount, "ARS")}`]
  if (months === 0) return lines[0]

  const free = salary.amount - fixed - rest
  lines.push(
    "",
    `• Fijos: ${formatCurrency(fixed, "ARS")}`,
    `• El resto del mes: ${formatCurrency(rest, "ARS")}, unos ${formatCurrency(rest / WEEKS_PER_MONTH, "ARS")} por semana`,
    ""
  )
  if (free > 0) {
    const dollars = exchangeRate ? `, unos ${formatCurrency(free / exchangeRate, "USD")}` : ""
    lines.push(`Te quedarían ${formatCurrency(free, "ARS")} para ahorrar${dollars}.`)
  } else {
    lines.push(`A este ritmo te faltarían ${formatCurrency(-free, "ARS")} para llegar a fin de mes.`)
  }
  lines.push(months === 1 ? "Según tu último mes completo." : `Según lo típico de tus últimos ${months} meses completos.`)
  return lines.join("\n")
}
