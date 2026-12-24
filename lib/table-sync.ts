/**
 * Mantener una tabla al día sin leerla de más ni pisar lo nuevo con lo viejo.
 */

export interface Loader<T> {
  /** Una lectura que empezó después de esta llamada: siempre ve lo ya guardado. */
  load: () => Promise<T>
  /** Espera a que no quede ninguna lectura pendiente. */
  idle: () => Promise<void>
}

/**
 * Una sola lectura a la vez. Si se pide otra con una en curso, todas las que
 * lleguen comparten la siguiente: la que está volando pudo haber salido antes
 * del cambio. Como nunca se cruzan, la última en llegar es la más nueva.
 */
export function createLoader<T>(read: () => Promise<T>): Loader<T> {
  let running: Promise<T> | null = null
  let queued: Promise<T> | null = null

  const start = () => {
    const current: Promise<T> = read().finally(() => {
      if (running === current) running = null
    })
    running = current
    return current
  }

  const load = () => {
    if (queued) return queued
    if (!running) return start()
    const next = () => {
      queued = null
      return start()
    }
    queued = running.then(next, next)
    return queued
  }

  const idle = async () => {
    while (queued ?? running) await (queued ?? running)!.catch(() => undefined)
  }

  return { load, idle }
}

export type Row = Record<string, unknown>

/** Lo que interesa de un evento `postgres_changes`. */
export interface Change {
  eventType: "INSERT" | "UPDATE" | "DELETE"
  new: Row
  old: Row
  errors?: unknown
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:/

/** Realtime y PostgREST escriben distinto el mismo número o la misma hora. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a == null || b == null) return a == b
  if (typeof a === "number" || typeof b === "number") return Number(a) === Number(b)
  if (typeof a === "object" || typeof b === "object") return JSON.stringify(a) === JSON.stringify(b)
  if (typeof a === "string" && typeof b === "string" && TIMESTAMP.test(a) && TIMESTAMP.test(b)) {
    return Date.parse(a) === Date.parse(b)
  }
  return false
}

/**
 * ¿Las filas ya leídas reflejan estos cambios?
 *
 * Es lo que pasa con lo que se guarda en este mismo dispositivo: se relee al
 * guardar y enseguida llega el aviso de eso mismo. Ante la duda contesta que no,
 * que sólo cuesta una lectura.
 */
export function alreadyApplied(rows: Row[] | undefined, changes: Change[]): boolean {
  if (!rows) return false
  const last = new Map<unknown, Change>()
  for (const change of changes) {
    const id = (change.eventType === "DELETE" ? change.old : change.new)?.id
    const incomplete = Array.isArray(change.errors) ? change.errors.length > 0 : Boolean(change.errors)
    if (id === undefined || incomplete) return false
    last.set(id, change)
  }

  const byId = new Map(rows.map((row) => [row.id, row]))
  return [...last].every(([id, change]) => {
    const row = byId.get(id)
    if (change.eventType === "DELETE") return !row
    return row !== undefined &&
      Object.keys(change.new).every((key) => !(key in row) || sameValue(row[key], change.new[key]))
  })
}

/** Junta lo que llega en una ventana corta: una operación de 20 filas son 20 avisos. */
export function createBatcher<T>(delayMs: number, flush: (items: T[]) => void) {
  let items: T[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  return {
    // La ventana no se renueva con cada aviso: una seguidilla larga igual se va mostrando.
    push(item: T) {
      items.push(item)
      timer ??= setTimeout(() => {
        const batch = items
        items = []
        timer = null
        flush(batch)
      }, delayMs)
    },
    cancel() {
      if (timer !== null) clearTimeout(timer)
      timer = null
      items = []
    },
  }
}
