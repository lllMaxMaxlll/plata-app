import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { createClient } from "@supabase/supabase-js"
import { createDbFetch } from "./db-fetch.ts"

const BASE = "https://ejemplo.supabase.co"
const limits = { read: 20, write: 20, refresh: 20 }

/** Un servidor que no contesta nunca: sólo termina si lo cortan. */
const hang: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))

describe("dbFetch", () => {
  test("una lectura colgada se corta como TimeoutError", async () => {
    await assert.rejects(createDbFetch(hang, limits)(`${BASE}/rest/v1/accounts`), { name: "TimeoutError" })
  })

  test("también corta si se cuelga el cuerpo", async () => {
    const stalled: typeof fetch = async (_input, init) =>
      new Response(new ReadableStream({
        start: (c) => init?.signal?.addEventListener("abort", () => c.error(init.signal!.reason)),
      }))
    await assert.rejects(createDbFetch(stalled, limits)(`${BASE}/rest/v1/accounts`), { name: "TimeoutError" })
  })

  test("el login y las fotos no llevan límite", async () => {
    const seen: (AbortSignal | null | undefined)[] = []
    const spy: typeof fetch = async (_input, init) => { seen.push(init?.signal); return new Response("{}") }
    const dbFetch = createDbFetch(spy, limits)
    await dbFetch(`${BASE}/auth/v1/token?grant_type=password`, { method: "POST" })
    await dbFetch(`${BASE}/storage/v1/object/avatars/x`, { method: "POST" })
    assert.deepEqual(seen, [undefined, undefined])
  })

  test("respeta respuestas sin cuerpo y el corte de quien llama", async () => {
    const empty = createDbFetch(async () => new Response(null, { status: 204 }), limits)
    assert.equal((await empty(`${BASE}/rest/v1/accounts`, { method: "DELETE" })).status, 204)

    const controller = new AbortController()
    const request = createDbFetch(hang, limits)(`${BASE}/rest/v1/accounts`, { signal: controller.signal })
    controller.abort()
    await assert.rejects(request, { name: "AbortError" })
  })

  // Con el cliente de verdad: lo que importa es qué hace supabase-js con el error.
  const client = (base: typeof fetch) => {
    let calls = 0
    const counted: typeof fetch = (input, init) => { calls++; return base(input, init) }
    const supabase = createClient(BASE, "clave", {
      global: { fetch: createDbFetch(counted, limits) },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    return { supabase, calls: () => calls }
  }

  test("una escritura sin respuesta no se repite y pide verificar", async () => {
    for (const base of [hang, async () => { throw new TypeError("fetch failed") }]) {
      const { supabase, calls } = client(base)
      const { error } = await supabase.rpc("create_transaction", {})
      assert.equal(calls(), 1)
      assert.match(error!.message, /^Sin confirmar: .*Fijate si quedó guardado/)
    }
  })

  test("una lectura cortada se reintenta sola", async () => {
    let first = true
    const { supabase, calls } = client((input, init) => {
      if (first) { first = false; return hang(input, init) }
      return Promise.resolve(Response.json([{ id: "a" }]))
    })
    const { data, error } = await supabase.from("accounts").select("*")
    assert.equal(error, null)
    assert.deepEqual(data, [{ id: "a" }])
    assert.equal(calls(), 2)
  })
})
