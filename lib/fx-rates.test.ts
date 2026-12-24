import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { fxIsStale, fxUpdatedLabel, readDolarApi } from "./fx-rates.ts"

const api = [
  { casa: "oficial", venta: 1640 },
  { casa: "blue", venta: 1670 },
  { casa: "bolsa", venta: 1659.5 },
  { casa: "contadoconliqui", venta: 1750.7 },
]

describe("cotización", () => {
  test("lee las cuatro", () => {
    assert.deepEqual(readDolarApi(api), { oficial: 1640, blue: 1670, mep: 1659.5, ccl: 1750.7 })
  })

  test("si falta una o viene rota no inventa", () => {
    assert.equal(readDolarApi(api.slice(1)), null)
    assert.equal(readDolarApi([...api.slice(1), { casa: "oficial", venta: null }]), null)
    assert.equal(readDolarApi({ error: "x" }), null)
  })

  test("vence a las seis horas, o si nunca se trajo", () => {
    const now = Date.parse("2026-12-23T18:00:00Z")
    assert.equal(fxIsStale("2026-12-23T13:00:00Z", now), false)
    assert.equal(fxIsStale("2026-12-23T11:00:00Z", now), true)
    assert.equal(fxIsStale("", now), true)
  })

  test("muestra la fecha si no es de hoy", () => {
    const now = new Date(2026, 11, 23, 18)
    assert.match(fxUpdatedLabel(new Date(2026, 11, 23, 14, 5).toISOString(), now)!, /14:05|02:05/)
    assert.equal(fxUpdatedLabel(new Date(2026, 11, 2, 14).toISOString(), now), "2/12")
    assert.equal(fxUpdatedLabel("", now), null)
  })
})
