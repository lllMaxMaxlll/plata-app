import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { findPayday, paydayMessage, typicalMonth } from "./payday.ts"
import type { Transaction } from "./finance-data.ts"

const tx = (type: Transaction["type"], category: string, amount: number, day: string, extra: Partial<Transaction> = {}): Transaction => ({
  id: `${category}${day}`, type, category, amount, date: `${day}T15:00:00Z`, accountId: "a", currency: "ARS", ...extra,
})
const history = [
  tx("income", "Salario", 5000, "2027-01-04"),
  tx("income", "Salario", 1700, "2026-12-18"), // aguinaldo
  tx("income", "Salario", 5200, "2026-12-02"),
  tx("income", "Salario", 5100, "2026-11-03"),
  ...["2026-10", "2026-11", "2026-12"].flatMap((m, i) => [
    tx("expense", "Alquiler", 600, `${m}-05`),
    tx("expense", "Internet / Teléfono ", 40, `${m}-06`),
    tx("expense", "Comida", [1000, 9000, 2000][i], `${m}-10`),
    tx("expense", "Inversiones", 500, `${m}-11`),
  ]),
]

describe("día de cobro", () => {
  test("reconoce el sueldo recién entrado", () => {
    assert.equal(findPayday(history, "2027-01-05")?.amount, 5000)
    assert.equal(findPayday(history, "2027-01-07"), null)
  })

  test("un aguinaldo no abre el mes", () => {
    assert.equal(findPayday(history.slice(1), "2026-12-18"), null)
  })

  test("lo típico separa fijos, no cuenta inversiones ni el mes en curso", () => {
    const month = typicalMonth(history, ["Alquiler", "Internet / Teléfono"], "2027-01-05")
    assert.deepEqual(month, { months: 3, fixed: 640, rest: 2000 })
  })

  test("dice cuánto queda, y en dólares", () => {
    const text = paydayMessage(history[0], history, ["Alquiler", "Internet / Teléfono"], 10, "2027-01-05")
    assert.match(text, /Te quedarían .*2\.360.*236/)
  })

  test("avisa si no alcanza", () => {
    const text = paydayMessage({ ...history[0], amount: 1000 }, history, ["Alquiler"], null, "2027-01-05")
    assert.match(text, /te faltarían/)
  })
})
