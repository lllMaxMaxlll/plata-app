/** Cada cuánto se vuelve a pedir la cotización sola, al abrir o volver a la app. */
export const FX_MAX_AGE_MS = 6 * 60 * 60 * 1000

export interface FxRates {
  blue: number
  oficial: number
  mep: number
  ccl: number
}

const CASAS: Record<keyof FxRates, string> = {
  blue: "blue",
  oficial: "oficial",
  mep: "bolsa",
  ccl: "contadoconliqui",
}

/**
 * Lee la respuesta de DolarApi. `null` si falta alguna: un valor de relleno se
 * guardaba como si fuera la cotización del día.
 */
export function readDolarApi(data: unknown): FxRates | null {
  if (!Array.isArray(data)) return null
  const rates = {} as FxRates
  for (const key of Object.keys(CASAS) as (keyof FxRates)[]) {
    const venta = Number(data.find((d) => d?.casa === CASAS[key])?.venta)
    if (!Number.isFinite(venta) || venta <= 0) return null
    rates[key] = venta
  }
  return rates
}

export function fxIsStale(lastUpdated: string, now = Date.now()): boolean {
  const at = Date.parse(lastUpdated)
  return !Number.isFinite(at) || now - at > FX_MAX_AGE_MS
}

/** "14:05" si es de hoy, "2/12" si no: una hora sola hacía pasar por nueva una cotización de hace semanas. */
export function fxUpdatedLabel(lastUpdated: string, now = new Date()): string | null {
  const at = new Date(lastUpdated)
  if (Number.isNaN(at.getTime())) return null
  return at.toDateString() === now.toDateString()
    ? at.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" })
    : at.toLocaleDateString("es-AR", { day: "numeric", month: "numeric" })
}
