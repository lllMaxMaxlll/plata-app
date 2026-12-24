import { INVESTMENT_CATEGORY, isEarning } from "./cash-flow.ts"
import type { StockTransaction, Transaction } from "./finance-data.ts"

/**
 * Lo que las acciones ya dejaron en la mano: la diferencia entre lo que se
 * vendió y lo que había costado (a costo promedio, como la cartera) más los
 * dividendos. No incluye lo que todavía está invertido.
 */
export function realizedResults(
  trades: StockTransaction[],
  transactions: Transaction[]
): { sales: number; dividends: number; bySymbol: { symbol: string; result: number }[] } {
  const positions = new Map<string, { shares: number; cost: number }>()
  const results = new Map<string, number>()

  for (const trade of [...trades].sort((a, b) => a.date.localeCompare(b.date))) {
    const position = positions.get(trade.symbol) ?? { shares: 0, cost: 0 }
    if (trade.type === "buy") {
      position.shares += trade.shares
      position.cost += trade.shares * trade.price
    } else if (position.shares > 0) {
      const sold = Math.min(trade.shares, position.shares)
      const cost = position.cost * (sold / position.shares)
      results.set(trade.symbol, (results.get(trade.symbol) ?? 0) + sold * trade.price - cost)
      position.shares -= sold
      position.cost -= cost
    }
    positions.set(trade.symbol, position)
  }

  const dividends = transactions
    .filter((tx) => tx.category === INVESTMENT_CATEGORY && tx.currency === "USD" && isEarning(tx))
    .reduce((sum, tx) => sum + tx.amount, 0)

  return {
    sales: [...results.values()].reduce((sum, r) => sum + r, 0),
    dividends,
    bySymbol: [...results].map(([symbol, result]) => ({ symbol, result })).sort((a, b) => b.result - a.result),
  }
}
