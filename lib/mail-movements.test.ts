import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { mailCategoryKeyboard, mailKeyboard, mailQuestion, readMailChoice, readMailEvents } from "./mail-movements.ts"
import { readUpdate } from "./telegram.ts"
import type { Account } from "./finance-data.ts"

const account = (id: string, name: string, currency: Account["currency"] = "ARS"): Account => ({
  id, name, currency, kind: "wallet", balance: 0,
})
const ARQ = "D848757E-B218-4545-B109-797CA3883367"
const MP = "6F28ECEE-1BFF-417F-96FE-907463AD8994"
const accounts = [account(ARQ, "ARC Pesos"), account("usd", "ARC Dolar", "USD"), account(MP, "Mercado Pago")]
const id = "0123456789ab"
const event = {
  external_id: "<a@b>", source: "arq", kind: "transfer", amount: 20000, currency: "ARS",
  occurred_at: "2026-12-22T12:35:22Z", account: "ARC Pesos",
}
const data = (k: ReturnType<typeof mailKeyboard>) => k.inline_keyboard.flat().map((b) => b.callback_data)

describe("readMailEvents", () => {
  test("acepta un evento válido", () => {
    assert.equal(readMailEvents({ events: [event] })?.[0].occurredAt, "2026-12-22T12:35:22.000Z")
  })
  test("un evento roto rechaza la tanda entera", () => {
    for (const bad of [{ amount: 0 }, { amount: "20" }, { currency: "EUR" }, { kind: "x" }, { occurred_at: "ayer" }, { external_id: "" }])
      assert.equal(readMailEvents({ events: [event, { ...event, ...bad }] }), null)
    assert.equal(readMailEvents({ events: Array(6).fill(event) }), null)
    assert.equal(readMailEvents(null), null)
  })
})

describe("botones", () => {
  test("una transferencia ofrece las otras cuentas de la misma moneda", () => {
    const k = mailKeyboard({ id, kind: "transfer", currency: "ARS", accountId: ARQ }, accounts, [])
    assert.deepEqual(data(k), [`m:${id}:to:${MP}`, `m:${id}:cats`, `m:${id}:skip`])
  })
  test("un ingreso ofrece categorías y cuentas de origen", () => {
    const k = mailKeyboard({ id, kind: "income", currency: "ARS", accountId: ARQ }, accounts, ["Salario"])
    assert.deepEqual(data(k), [`m:${id}:inc:Salario`, `m:${id}:from:${MP}`, `m:${id}:skip`])
  })
  test("un gasto ofrece primero la cuenta del correo", () => {
    const k = mailKeyboard({ id, kind: "expense", currency: "ARS", accountId: MP }, accounts, [])
    assert.deepEqual(data(k), [`m:${id}:acc:${MP}`, `m:${id}:acc:${ARQ}`, `m:${id}:skip`])
  })
  test("ningún callback pasa los 64 bytes y todos se vuelven a leer", () => {
    const all = [
      ...data(mailKeyboard({ id, kind: "transfer", currency: "ARS", accountId: ARQ }, accounts, [])),
      ...data(mailCategoryKeyboard(id, ["Internet / Teléfono", "Dos: puntos", "á".repeat(40)])),
    ]
    for (const d of all) {
      assert.ok(Buffer.byteLength(d) <= 64, d)
      assert.ok(readMailChoice(d), d)
    }
    assert.equal(readMailChoice(`m:${id}:exp:Dos: puntos`)?.arg, "Dos: puntos")
    assert.ok(!all.some((d) => d.includes("ááá")))
  })
  test("rechaza callbacks deformes", () => {
    for (const d of ["m:zz:skip", `m:${id}:borrar`, `m:${id}:to`, "acct:x"]) assert.equal(readMailChoice(d), null)
  })
})

test("la pregunta muestra la hora argentina", () => {
  const text = mailQuestion(
    { id, source: "arq", kind: "transfer", amount: 20000, currency: "ARS", occurredAt: "2026-12-23T01:22:00Z", note: null, accountId: ARQ },
    accounts
  )
  assert.match(text, /ARC Pesos/)
  assert.match(text, /22\/12.*22:22/)
})

test("readUpdate deja pasar los botones de correo sin mensaje citado", () => {
  const u = readUpdate({ callback_query: { id: "q", data: `m:${id}:skip`, message: { message_id: 7, chat: { id: 1 } } } })
  assert.equal(u?.mailCallback, `m:${id}:skip`)
  assert.equal(u?.keyboardMessageId, 7)
})
