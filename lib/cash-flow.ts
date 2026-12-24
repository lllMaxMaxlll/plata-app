import type { Transaction } from "./finance-data.ts"

/** La categoría con la que `record_stock_trade` anota el lado en dólares. */
export const INVESTMENT_CATEGORY = "Inversiones"

/** Lo que una inversión rinde sí es un ingreso. */
const YIELD = /dividendo|inter[eé]s|rendimiento|cup[oó]n/i

/**
 * ¿Es plata que cambió de forma y no un gasto ni un ingreso? Comprar acciones
 * te deja con acciones, y venderlas te devuelve lo que ya era tuyo.
 */
export function isInvestmentMove(tx: Pick<Transaction, "type" | "category" | "note">): boolean {
  if (tx.type === "transfer" || tx.category !== INVESTMENT_CATEGORY) return false
  return tx.type === "expense" || !YIELD.test(tx.note ?? "")
}

/** Un gasto de verdad: ni transferencia ni compra de una inversión. */
export function isSpending(tx: Transaction): boolean {
  return tx.type === "expense" && !isInvestmentMove(tx)
}

/** Un ingreso de verdad: ni transferencia ni venta de una inversión. */
export function isEarning(tx: Transaction): boolean {
  return tx.type === "income" && !isInvestmentMove(tx)
}
