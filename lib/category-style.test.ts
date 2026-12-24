import assert from "node:assert/strict"
import test from "node:test"
import { assignCategoryColors, CATEGORY_PALETTE, categoryKey, topWithRest } from "./category-style.ts"

const OLD = "oklch(0.7 0.13 230)"

test("las categorías con el mismo color viejo dejan de compartirlo", () => {
  const colors = assignCategoryColors(["Alquiler", "PedidosYa", "Ropa"].map((name) => ({ name, color: OLD })))
  assert.equal(new Set(colors.values()).size, 3)
})

test("un color elegido de la paleta nueva se respeta y no se lo dan a otra", () => {
  const chosen = CATEGORY_PALETTE[0]
  const colors = assignCategoryColors([{ name: "Alquiler", color: OLD }, { name: "Viajes", color: chosen }])
  assert.equal(colors.get("viajes"), chosen)
  assert.notEqual(colors.get("alquiler"), chosen)
})

test("el reparto no depende del orden de entrada", () => {
  const list = ["Ropa", "Alquiler", "Comida"].map((name) => ({ name, color: OLD }))
  assert.deepEqual([...assignCategoryColors(list)].sort(), [...assignCategoryColors([...list].reverse())].sort())
})

test("con más categorías que tonos repite lo menos posible", () => {
  const list = Array.from({ length: 20 }, (_, i) => ({ name: `Cat ${i}`, color: OLD }))
  const counts = new Map<string, number>()
  for (const color of assignCategoryColors(list).values()) counts.set(color, (counts.get(color) ?? 0) + 1)
  assert.equal(counts.size, CATEGORY_PALETTE.length)
  assert.equal(Math.max(...counts.values()), 2)
})

test("la clave ignora acentos y mayúsculas", () => {
  assert.equal(categoryKey(" Educación "), categoryKey("educacion"))
})

test("topWithRest conserva el total", () => {
  const rows = [5, 9, 1, 7, 3, 2, 8].map((amount) => ({ amount }))
  const { top, rest } = topWithRest(rows, 5)
  assert.deepEqual(top.map((r) => r.amount), [9, 8, 7, 5, 3])
  assert.equal(rest, 3)
  assert.equal(topWithRest(rows.slice(0, 6), 5).rest, 0)
})
