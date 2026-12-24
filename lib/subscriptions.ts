import { argentinaDay, addDays } from "./argentina-time.ts"
import { normalizeText } from "./categorize.ts"
import type { Currency, Transaction } from "./finance-data.ts"

/**
 * Las suscripciones que están vivas, deducidas de los movimientos: lo que se
 * pagó en la categoría Suscripciones en los últimos 45 días, agrupado por nota.
 */
export interface Subscription {
  name: string
  amount: number
  currency: Currency
  lastDay: string
  /** Cuánto subió contra el cobro anterior, de 0 a 1; null si no subió. */
  increase: number | null
}

const CATEGORY = "suscripciones"

/** Un mes largo y un poco más: el cobro se corre unos días o se anota tarde. */
const ALIVE_DAYS = 45

/** Por debajo es el redondeo del dólar tarjeta, no un aumento. */
const MIN_INCREASE = 0.03

export function detectSubscriptions(transactions: Transaction[], today: string): Subscription[] {
  const groups = new Map<string, Transaction[]>()
  for (const tx of transactions) {
    if (tx.type !== "expense" || normalizeText(tx.category) !== CATEGORY || !tx.note?.trim()) continue
    const key = `${normalizeText(tx.note)}|${tx.currency ?? "ARS"}`
    groups.set(key, [...(groups.get(key) ?? []), tx])
  }

  const since = addDays(today, -ALIVE_DAYS)
  const found: Subscription[] = []
  for (const group of groups.values()) {
    const [last, previous] = group.sort((a, b) => b.date.localeCompare(a.date))
    const lastDay = argentinaDay(last.date)
    if (lastDay < since) continue
    const change = previous ? last.amount / previous.amount - 1 : 0
    found.push({
      name: last.note!.trim(),
      amount: last.amount,
      currency: last.currency ?? "ARS",
      lastDay,
      increase: change >= MIN_INCREASE ? change : null,
    })
  }
  return found.sort((a, b) => a.currency.localeCompare(b.currency) || b.amount - a.amount)
}

export function subscriptionTotals(subscriptions: Subscription[]): Record<Currency, number> {
  const totals = { ARS: 0, USD: 0 }
  for (const s of subscriptions) totals[s.currency] += s.amount
  return totals
}
