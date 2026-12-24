import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { alreadyApplied, createBatcher, createLoader, type Change } from "./table-sync.ts"

function manualReads() {
  const pending: { resolve: (v: number) => void; reject: (e: Error) => void }[] = []
  const read = () => new Promise<number>((resolve, reject) => pending.push({ resolve, reject }))
  return { pending, read }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))

describe("createLoader", () => {
  test("nunca hay dos lecturas a la vez, y las que esperan comparten la siguiente", async () => {
    const { pending, read } = manualReads()
    const { load } = createLoader(read)
    const first = load()
    const second = load()
    const third = load()
    assert.equal(pending.length, 1)
    pending[0].resolve(1)
    assert.equal(await first, 1)
    await tick()
    assert.equal(pending.length, 2)
    pending[1].resolve(2)
    assert.deepEqual(await Promise.all([second, third]), [2, 2])
    assert.equal(pending.length, 2)
  })

  test("pedir justo cuando termina una lectura tampoco las cruza", async () => {
    let active = 0
    let most = 0
    const { load, idle } = createLoader(async () => {
      most = Math.max(most, ++active)
      await tick()
      active--
    })
    void load().then(() => load())
    void load().then(() => load())
    await idle()
    await tick()
    await idle()
    assert.equal(most, 1)
  })

  test("un error no traba las siguientes", async () => {
    const { pending, read } = manualReads()
    const { load, idle } = createLoader(read)
    const first = load()
    const second = load()
    pending[0].reject(new Error("corte"))
    await assert.rejects(first)
    await tick()
    pending[1].resolve(2)
    assert.equal(await second, 2)
    await idle()
  })
})

describe("alreadyApplied", () => {
  const row = { id: "a", amount: 10.5, note: null, occurred_at: "2026-12-23T10:00:00+00:00" }
  const change = (eventType: Change["eventType"], next: object, old: object = {}): Change =>
    ({ eventType, new: next as Change["new"], old: old as Change["old"], errors: null })

  test("reconoce lo propio aunque cambie el formato", () => {
    assert.ok(alreadyApplied([row], [
      change("INSERT", { ...row, amount: "10.50", occurred_at: "2026-12-23 10:00:00+00:00" }),
    ]))
  })
  test("un valor distinto o una fila desconocida obligan a releer", () => {
    assert.ok(!alreadyApplied([row], [change("UPDATE", { ...row, amount: 11 })]))
    assert.ok(!alreadyApplied([row], [change("UPDATE", { ...row, note: "x" })]))
    assert.ok(!alreadyApplied([row], [change("INSERT", { ...row, id: "b" })]))
    assert.ok(!alreadyApplied(undefined, [change("INSERT", row)]))
  })
  test("borrados: aplicado sólo si la fila ya no está", () => {
    assert.ok(alreadyApplied([], [change("DELETE", {}, { id: "a" })]))
    assert.ok(!alreadyApplied([row], [change("DELETE", {}, { id: "a" })]))
  })
  test("de varios cambios a una fila cuenta el último", () => {
    assert.ok(alreadyApplied([row], [change("UPDATE", { ...row, amount: 1 }), change("UPDATE", row)]))
    assert.ok(!alreadyApplied([row], [change("UPDATE", row), change("DELETE", {}, { id: "a" })]))
  })
  test("sin id o con un aviso incompleto, se relee", () => {
    assert.ok(!alreadyApplied([], [change("DELETE", {}, { symbol: "GGAL" })]))
    assert.ok(!alreadyApplied([row], [{ ...change("INSERT", row), errors: ["413"] }]))
  })
})

test("createBatcher: junta lo de una ventana y cancelar lo descarta", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const flushed: number[][] = []
  const batcher = createBatcher<number>(300, (items) => flushed.push(items))
  batcher.push(1)
  t.mock.timers.tick(200)
  batcher.push(2)
  t.mock.timers.tick(100)
  assert.deepEqual(flushed, [[1, 2]])
  batcher.push(3)
  batcher.cancel()
  t.mock.timers.tick(1000)
  assert.equal(flushed.length, 1)
})
