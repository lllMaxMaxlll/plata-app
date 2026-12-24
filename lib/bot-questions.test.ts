import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { answerBalance, answerMovements, readQuestion } from "./bot-questions.ts"
import type { Account, Transaction } from "./finance-data.ts"

const now = new Date("2026-12-24T01:30:00Z") // 23/12 a las 22:30 en Argentina
const tx = (category: string, amount: number, date: string, extra: Partial<Transaction> = {}): Transaction => ({
  id: `${category}${amount}${date}`, type: "expense", category, amount, date, accountId: "a", currency: "ARS", ...extra,
})
const ask = (text: string, list: Transaction[]) => answerMovements(readQuestion(text, now), list)

const history = [
  tx("Comida", 1000, "2026-12-22T15:00:00Z", { note: "Super" }),
  tx("Comida", 500, "2026-12-01T03:00:00Z", { note: "Pan" }), // 1/12 a las 00:00 en Argentina
  tx("Comida", 9000, "2026-12-01T02:00:00Z", { note: "Asado" }), // todavía 30/11
  tx("Transporte", 700, "2026-12-10T15:00:00Z", { note: "[Negrita] Fuel" }),
  tx("Inversiones", 100, "2026-12-22T15:00:00Z", { currency: "USD", note: "Compra de INTC" }),
  tx("Salario", 5000, "2026-12-02T15:00:00Z", { type: "income" }),
]

describe("preguntas al bot", () => {
  test("una categoría, en el mes de Argentina", () => {
    const answer = ask("cuánto llevo en comida?", history)
    assert.match(answer, /Comida, este mes: .*1\.500/)
    assert.match(answer, /2 movimientos/)
  })

  test("el mes pasado", () => assert.match(ask("cuánto gasté en comida el mes pasado", history), /9\.000/))

  test("nafta encuentra lo que se cargó desde el vehículo", () => {
    assert.match(ask("cuanto en nafta este mes", history), /700/)
  })

  test("el total no cuenta inversiones, y las dice aparte", () => {
    const answer = ask("cuánto gasté este mes", history)
    assert.match(answer, /2\.200/)
    assert.match(answer, /invertiste .*100/)
  })

  test("ingresos", () => assert.match(ask("cuánto cobré este mes", history), /5\.000/))

  test("si no hay nada lo dice", () => assert.match(ask("cuánto en veterinario", history), /No encontré nada/))

  test("el saldo, con y sin plata", () => {
    assert.equal(readQuestion("cuánto tengo?", now).kind, "balance")
    const account: Account = { id: "a", name: "ARC", currency: "ARS", balance: 10, kind: "bank" }
    assert.match(answerBalance([account, { ...account, name: "Vacía", balance: 0 }]), /ARC/)
    assert.doesNotMatch(answerBalance([account, { ...account, name: "Vacía", balance: 0 }]), /Vacía/)
  })
})
