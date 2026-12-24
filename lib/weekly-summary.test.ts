import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { addDays, weekday } from "./argentina-time.ts"
import { detectSubscriptions } from "./subscriptions.ts"
import { realizedResults } from "./stock-results.ts"
import { weeklySummary } from "./weekly-summary.ts"
import type { DueItem, StockTransaction, Transaction } from "./finance-data.ts"

const tx = (amount: number, day: string, extra: Partial<Transaction> = {}): Transaction => ({
  id: `${amount}${day}`, type: "expense", category: "Comida", amount, date: `${day}T15:00:00Z`, accountId: "a", currency: "ARS", ...extra,
})
const sub = (note: string, amount: number, day: string) => tx(amount, day, { category: "Suscripciones", note })

test("días de Argentina", () => {
  assert.equal(weekday("2026-12-27"), 6)
  assert.equal(weekday("2026-12-21"), 0)
  assert.equal(addDays("2026-12-31", 1), "2027-01-01")
})

describe("resumen semanal", () => {
  test("compara con las semanas que tienen historial", () => {
    const text = weeklySummary(
      [tx(3000, "2026-12-22"), tx(1000, "2026-12-15"), tx(3000, "2026-12-08"), tx(90000, "2026-12-09", { category: "Alquiler" }), tx(99, "2026-12-23", { category: "Inversiones", currency: "USD" })],
      [{ title: "Seguro", amount: 26069, currency: "ARS", dueDate: "2027-01-02", status: "pending" } as DueItem,
       { title: "Gym", amount: 80000, currency: "ARS", dueDate: "2027-01-07", status: "pending" } as DueItem],
      ["Alquiler"],
      "2026-12-27"
    )
    assert.match(text, /3\.000/)
    assert.match(text, /50% más que una semana típica \(.*2\.000/)
    assert.match(text, /Invertiste .*99/)
    assert.match(text, /Seguro: .*vence el 02\/01/)
    assert.doesNotMatch(text, /Gym/)
  })

  test("sin historial no compara", () => assert.doesNotMatch(weeklySummary([], [], [], "2026-12-27"), /típica/))
})

describe("suscripciones", () => {
  test("las vivas, con el aumento", () => {
    const found = detectSubscriptions(
      [sub("Youtube Premium", 16135.77, "2026-11-20"), sub("youtube premium", 16124.57, "2026-12-22"),
       sub("Meli +", 5490, "2026-11-17"), sub("Meli +", 6500, "2026-12-22"), sub("Netflix", 13768, "2026-07-03")],
      "2026-12-23"
    )
    assert.deepEqual(found.map((s) => [s.name, s.increase === null]), [["youtube premium", true], ["Meli +", false]])
  })
})

test("resultado realizado: a costo promedio, más dividendos y sin contar lo que sigue invertido", () => {
  const trade = (type: "buy" | "sell", shares: number, price: number, day: string): StockTransaction => ({
    id: day, symbol: "INTC", type, shares, price, date: day, accountId: "a",
  })
  const result = realizedResults(
    [trade("buy", 1, 100, "2026-01-01"), trade("buy", 1, 200, "2026-01-02"), trade("sell", 1, 180, "2026-01-03")],
    [tx(2, "2026-01-04", { type: "income", currency: "USD", category: "Inversiones", note: "Dividendo INTC" }),
     tx(180, "2026-01-03", { type: "income", currency: "USD", category: "Inversiones", note: "Venta de 1 acciones" })]
  )
  assert.equal(result.sales, 30)
  assert.equal(result.dividends, 2)
})
