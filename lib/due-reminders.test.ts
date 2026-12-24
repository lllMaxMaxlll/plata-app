import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { argentinaClock } from "./argentina-time.ts"
import { dueReminders, shouldCheckReminders } from "./due-reminders.ts"
import type { DueItem } from "./finance-data.ts"

const item = (dueDate: string, overrides: Partial<DueItem> = {}): DueItem => ({
  id: "gym", title: "Gym", category: "Suscripciones", amount: 80000, currency: "ARS", dueDate,
  frequency: "monthly", reminderDaysBefore: 3, status: "pending", autoRenew: true,
  createdAt: "2026-12-08", ...overrides,
} as DueItem)
const stage = (due: string, today: string) => dueReminders([item(due)], today)[0]?.key.split(":").pop()

describe("dueReminders", () => {
  test("respeta los días de aviso", () => {
    assert.equal(stage("2027-01-07", "2027-01-03"), undefined)
    assert.equal(stage("2027-01-07", "2027-01-04"), "soon")
    assert.equal(stage("2027-01-07", "2027-01-07"), "today")
    assert.equal(stage("2027-01-07", "2027-01-08"), "overdue")
  })

  test("la clave no cambia de un día al otro dentro de la misma etapa", () => {
    const key = (today: string) => dueReminders([item("2027-01-07")], today)[0].key
    assert.equal(key("2027-01-04"), key("2027-01-06"))
    assert.equal(key("2027-01-08"), key("2027-01-20"))
  })

  test("lo pagado no avisa, y lo más urgente va primero", () => {
    const list = dueReminders(
      [item("2027-01-07"), item("2027-01-04", { id: "seguro", title: "Seguro" }), item("2027-01-05", { status: "paid" })],
      "2027-01-05"
    )
    assert.deepEqual(list.map((r) => r.text.split(":")[0]), ["• Seguro", "• Gym"])
    assert.match(list[0].text, /venció ayer/)
    assert.match(list[1].text, /vence en 2 días/)
  })
})

describe("horario", () => {
  test("usa el día de Argentina, no el de UTC", () => {
    assert.deepEqual(argentinaClock(new Date("2026-12-24T01:30:00Z")), { date: "2026-12-23", hour: 22, minute: 30 })
  })

  test("una vez por hora, de 9 a 20", () => {
    assert.equal(shouldCheckReminders(new Date("2026-12-23T12:00:00Z")), true)
    assert.equal(shouldCheckReminders(new Date("2026-12-23T12:05:00Z")), false)
    assert.equal(shouldCheckReminders(new Date("2026-12-23T11:00:00Z")), false)
    assert.equal(shouldCheckReminders(new Date("2026-12-24T00:00:00Z")), false)
  })
})
