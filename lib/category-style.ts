/**
 * Color de cada categoría.
 *
 * El lima y el coral quedan afuera a propósito: en la app significan "acción" y
 * "apurate". Todos los tonos son claros y llevan el ícono en tinta encima, en
 * los dos temas.
 */
export const CATEGORY_PALETTE = [
  "#8cc4e6", // cielo
  "#b9a3e3", // uva
  "#ffc08a", // durazno
  "#8fd3b6", // menta
  "#f2a3c0", // rosa
  "#e8c547", // mostaza
  "#5fb3b5", // petróleo
  "#cf9070", // arcilla
  "#8f9fe8", // índigo
  "#aeb95f", // oliva
  "#cc8ac6", // malva
  "#cfc2a4", // arena
  "#9db0bd", // acero
  "#4f9d84", // pino
  "#83bd80", // hoja
  "#b39c8c", // cacao
] as const

/** Lo que no tiene categoría propia: "Otras" o una que ya se borró. */
export const NEUTRAL_CATEGORY_COLOR = "#b8c0b2"

/** La clave con la que se comparan nombres: sin mayúsculas ni acentos. */
export function categoryKey(name: string): string {
  return name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase()
}

/**
 * Reparte los colores sin repetir mientras alcancen.
 *
 * Un color de la paleta actual lo eligió el usuario y se respeta. Los guardados
 * con la paleta vieja se repetían entre categorías: esos reciben el próximo tono
 * libre, por orden alfabético para que no cambien de una pantalla a otra. No se
 * escribe nada en la base; al editar la categoría queda guardado el nuevo.
 */
export function assignCategoryColors(
  categories: readonly { name: string; color: string; type?: string }[]
): Map<string, string> {
  const palette: readonly string[] = CATEGORY_PALETTE
  const assigned = new Map<string, string>()
  const uses = new Map<string, number>(palette.map((color) => [color, 0]))
  const take = (key: string, color: string) => {
    assigned.set(key, color)
    uses.set(color, (uses.get(color) ?? 0) + 1)
  }

  // Los gastos primero: son los que comparten gráfico.
  const sorted = [...categories].sort(
    (a, b) => Number(a.type === "income") - Number(b.type === "income") || a.name.localeCompare(b.name, "es")
  )
  for (const { name, color } of sorted) {
    const key = categoryKey(name)
    if (!assigned.has(key) && palette.includes(color)) take(key, color)
  }
  for (const { name } of sorted) {
    const key = categoryKey(name)
    if (assigned.has(key)) continue
    const least = Math.min(...uses.values())
    take(key, palette.find((color) => uses.get(color) === least)!)
  }
  return assigned
}

/** Las `limit` más grandes y el resto sumado, para que un gráfico se pueda leer. */
export function topWithRest<T extends { amount: number }>(rows: readonly T[], limit = 5): { top: T[]; rest: number } {
  const sorted = [...rows].sort((a, b) => b.amount - a.amount)
  // Con una sola de más, "Otras" ocuparía el mismo lugar y diría menos.
  if (sorted.length <= limit + 1) return { top: sorted, rest: 0 }
  return { top: sorted.slice(0, limit), rest: sorted.slice(limit).reduce((sum, r) => sum + r.amount, 0) }
}
