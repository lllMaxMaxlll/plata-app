import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { fetchAll, PAGE_SIZE } from "./fetch-all.ts"

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i) }))
const from = (all: { id: string }[]) => async (a: number, b: number) => ({
  data: all.slice(a, b + 1),
  error: null,
})

describe("fetchAll", () => {
  test("trae todo, pasado el tope de 1.000 y en orden", async () => {
    for (const n of [0, 1, PAGE_SIZE, 1000, 2345]) {
      const { data } = await fetchAll(from(rows(n)))
      assert.deepEqual(data, rows(n))
    }
  })

  test("no repite una fila que se corrió de página", async () => {
    const all = rows(PAGE_SIZE + 10)
    let calls = 0
    const { data } = await fetchAll(async (a, b) => {
      const list = calls++ === 0 ? all : [{ id: "nueva" }, ...all]
      return { data: list.slice(a, b + 1), error: null }
    })
    assert.equal(new Set(data!.map((r) => r.id)).size, data!.length)
    assert.equal(data!.length, all.length)
  })

  test("si falla una página no devuelve la mitad", async () => {
    const all = rows(PAGE_SIZE * 2)
    const { data, error } = await fetchAll(async (a, b) =>
      a === 0 ? { data: all.slice(a, b + 1), error: null } : { data: null, error: { message: "corte" } }
    )
    assert.equal(data, null)
    assert.equal(error?.message, "corte")
  })
})
