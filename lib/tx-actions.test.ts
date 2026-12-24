import { test } from "node:test"
import assert from "node:assert/strict"
import { categoryKeyboard, readTxChoice, txKeyboard, undoKeyboard } from "./tx-actions.ts"
import { readUpdate } from "./telegram.ts"

const id = "D848757E-B218-4545-B109-797CA3883367"

test("los botones se leen de vuelta y entran en 64 bytes", () => {
  const keyboards = [txKeyboard(id, "expense"), undoKeyboard(id), categoryKeyboard(id, ["Internet / Teléfono", "Comida", "x".repeat(40)])]
  const buttons = keyboards.flatMap((k) => k.inline_keyboard.flat())
  for (const b of buttons) {
    assert.ok(new TextEncoder().encode(b.callback_data).length <= 64, b.text)
    assert.equal(readTxChoice(b.callback_data)?.id, id)
  }
  assert.ok(buttons.some((b) => b.text === "Internet / Teléfono"))
  assert.equal(readTxChoice(`t:${id}:c`), null)
  assert.equal(readTxChoice("t:x:borrartodo"), null)
})

test("una transferencia no ofrece categoría", () => {
  assert.equal(txKeyboard(id, "transfer").inline_keyboard[0].length, 1)
})

test("el webhook distingue los botones del correo de los del movimiento", () => {
  const tap = (data: string) => readUpdate({ callback_query: { id: "1", data, message: { message_id: 9, chat: { id: 4 } } } })
  assert.equal(tap(`t:${id}:ask`)?.txCallback, `t:${id}:ask`)
  assert.equal(tap("m:0123456789ab:skip")?.mailCallback, "m:0123456789ab:skip")
  assert.equal(tap("m:0123456789ab:skip")?.txCallback, undefined)
})
