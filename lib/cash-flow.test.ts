import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { isEarning, isSpending } from "./cash-flow.ts"
import type { Transaction } from "./finance-data.ts"

const tx = (type: Transaction["type"], category: string, note?: string): Transaction => ({
  id: "1", type, category, note, amount: 100, accountId: "a", currency: "USD", date: "2026-12-22",
})

describe("gasto e ingreso reales", () => {
  test("comprar o vender una inversión no es ni gasto ni ingreso", () => {
    assert.equal(isSpending(tx("expense", "Inversiones", "Compra de 1 acciones de INTC @ $57")), false)
    assert.equal(isEarning(tx("income", "Inversiones", "Venta de 1 acciones de INTC @ $57")), false)
    assert.equal(isEarning(tx("income", "Inversiones", "Venta USDC 732")), false)
  })

  test("un dividendo sí es un ingreso", () => {
    assert.equal(isEarning(tx("income", "Inversiones", "Dividendo NVDA")), true)
  })

  test("lo demás sigue igual", () => {
    assert.equal(isSpending(tx("expense", "Comida")), true)
    assert.equal(isEarning(tx("income", "Salario")), true)
    assert.equal(isSpending(tx("transfer", "Transferencia")), false)
    assert.equal(isEarning(tx("transfer", "Transferencia")), false)
  })
})
