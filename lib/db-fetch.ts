/**
 * El `fetch` de los clientes de Supabase, con un límite de espera.
 *
 * Sin esto, una conexión que se cuelga (wifi de subte, el teléfono que cambia de
 * red) deja la lectura o el "Guardando…" esperando para siempre.
 */

export const READ_TIMEOUT_MS = 10_000
export const WRITE_TIMEOUT_MS = 20_000

type Kind = "read" | "write" | "refresh"

/** Qué pedidos llevan límite. `null`: login, registro, fotos y demás van derecho. */
function kindOf(url: string, method: string): Kind | null {
  const { pathname, searchParams } = new URL(url)
  const isRead = method === "GET" || method === "HEAD"
  if (pathname.startsWith("/rest/v1/")) return isRead ? "read" : "write"
  if (pathname === "/auth/v1/user" && isRead) return "read"
  // Toda consulta espera a que se renueve el token: si eso se cuelga, se cuelga todo.
  if (pathname === "/auth/v1/token" && searchParams.get("grant_type") === "refresh_token") return "refresh"
  return null
}

/** postgrest-js arma el mensaje como "nombre: texto", y así llega a la pantalla y al bot. */
function named(name: string, message: string): Error {
  const error = new Error(message)
  error.name = name
  return error
}

function unconfirmed(reason: string): Error {
  // Nunca se reintenta sola ni se afirma que falló: pudo haberse guardado igual.
  return named("Sin confirmar", `${reason} Fijate si quedó guardado antes de repetirlo.`)
}

export function createDbFetch(
  baseFetch: typeof fetch = (input, init) => fetch(input, init),
  limits = { read: READ_TIMEOUT_MS, refresh: WRITE_TIMEOUT_MS, write: WRITE_TIMEOUT_MS }
): typeof fetch {
  return async (input, init) => {
    const request = input instanceof Request ? input : null
    const kind = kindOf(request?.url ?? String(input), (init?.method ?? request?.method ?? "GET").toUpperCase())
    if (!kind) return baseFetch(input, init)

    const outer = init?.signal ?? request?.signal
    const controller = new AbortController()
    const forward = () => controller.abort(outer?.reason)
    if (outer?.aborted) forward()
    else outer?.addEventListener("abort", forward, { once: true })

    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, limits[kind])

    try {
      const response = await baseFetch(input, { ...init, signal: controller.signal })
      // El cuerpo también se puede colgar: se lee acá, dentro del límite.
      const body = await response.arrayBuffer()
      return new Response(body.byteLength ? body : null, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      })
    } catch (error) {
      if (outer?.aborted) throw error
      if (kind === "write") {
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          throw named("Sin conexión", "para guardar hace falta internet.")
        }
        throw unconfirmed(timedOut ? "Supabase no contestó a tiempo." : "Se cortó la conexión.")
      }
      // Con otro nombre que AbortError, postgrest-js reintenta las lecturas.
      if (timedOut) throw named("TimeoutError", "Supabase no contestó a tiempo.")
      throw error
    } finally {
      clearTimeout(timer)
      outer?.removeEventListener("abort", forward)
    }
  }
}

export const dbFetch = createDbFetch()
