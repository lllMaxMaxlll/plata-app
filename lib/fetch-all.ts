/**
 * Lee una consulta entera, de a páginas.
 *
 * PostgREST corta cada respuesta en `max_rows` (1.000) sin avisar: pasado ese
 * número, un `select` a secas devolvía sólo lo más nuevo y los meses viejos
 * desaparecían de los análisis.
 */

/** Por debajo del tope del servidor: una página llena significa "puede haber más". */
export const PAGE_SIZE = 500

interface Page<T> {
  data: T[] | null
  error: { message: string } | null
}

/**
 * `query` tiene que ordenar por algo único (el `id` como desempate): sin eso,
 * dos páginas pueden repetir una fila y saltearse otra.
 */
export async function fetchAll<T extends { id: string }>(
  query: (from: number, to: number) => PromiseLike<Page<T>>
): Promise<Page<T>> {
  // Por id: si entra un movimiento entre página y página, todo se corre un
  // lugar y la última fila de una vuelve a venir en la siguiente.
  const rows = new Map<string, T>()
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await query(from, from + PAGE_SIZE - 1)
    // Todo o nada: media historia se vería igual que la historia completa.
    if (error) return { data: null, error }
    for (const row of data ?? []) rows.set(row.id, row)
    if ((data?.length ?? 0) < PAGE_SIZE) return { data: [...rows.values()], error: null }
  }
}
