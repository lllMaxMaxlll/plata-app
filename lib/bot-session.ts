import { createClient, type SupabaseClient } from "@supabase/supabase-js"
import { matchByRules } from "@/lib/categorize"
import { classifyNote } from "@/lib/categorize-model"
import { dbFetch, READ_TIMEOUT_MS } from "@/lib/db-fetch"
import { fetchAll } from "@/lib/fetch-all"
import { toAccount, toTransaction } from "@/lib/supabase/mappers"
import type { Database } from "@/lib/database.types"
import type { Account, Transaction } from "@/lib/finance-data"

/**
 * La sesión con la que los canales automáticos (el bot de Telegram, el atajo
 * de Wallet) escriben en la base.
 *
 * **Escribe como vos, no como root.** Se autentica contra Supabase Auth con
 * credenciales propias y llama al mismo `create_transaction` que la web, así
 * que las RLS y el control de descubierto siguen aplicando. Con la service role
 * key pasaría lo contrario: saltearía las RLS y `auth.uid()` quedaría en null,
 * que es exactamente el `user_id` que el RPC necesita.
 *
 * Las credenciales conservan el prefijo `TELEGRAM_` porque el bot fue el primero
 * en usarlas; renombrarlas obligaría a recargar los secrets del Worker.
 */

/** Categoría de último recurso: `transactions.category` es NOT NULL. */
export const FALLBACK_CATEGORY = "Otros"

/** Un access token de Supabase dura una hora; lo pedimos de nuevo un rato antes. */
const TOKEN_MARGIN_MS = 60_000

let cachedToken: { value: string; expiresAt: number } | null = null

function config() {
  return {
    email: process.env.TELEGRAM_BOT_SUPABASE_EMAIL,
    password: process.env.TELEGRAM_BOT_SUPABASE_PASSWORD,
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
    supabaseKey:
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  }
}

/**
 * Cambia usuario y contraseña por un access token, y lo guarda mientras dure.
 *
 * Usamos el grant de password y no un refresh token guardado porque Supabase
 * rota los refresh tokens: el primero que usáramos invalidaría al siguiente, y
 * el bot quedaría afuera después de un mensaje.
 */
async function accessToken(): Promise<string | null> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + TOKEN_MARGIN_MS) {
    return cachedToken.value
  }

  const { supabaseUrl, supabaseKey, email, password } = config()
  if (!supabaseUrl || !supabaseKey || !email || !password) return null

  try {
    const response = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: supabaseKey, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    })
    if (!response.ok) {
      console.error(`[bot] login falló con ${response.status}`)
      return null
    }
    const data = (await response.json()) as { access_token?: string; expires_in?: number }
    if (!data.access_token) return null

    cachedToken = {
      value: data.access_token,
      expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
    }
    return cachedToken.value
  } catch (error) {
    console.error("[bot] login falló:", error)
    return null
  }
}

export type BotClient = SupabaseClient<Database>

function clientFor(token: string): BotClient {
  const { supabaseUrl, supabaseKey } = config()
  return createClient<Database>(supabaseUrl!, supabaseKey!, {
    global: { headers: { Authorization: `Bearer ${token}` }, fetch: dbFetch },
    // No hay navegador ni sesión que persistir: el token lo manejamos nosotros.
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

async function loadAccounts(supabase: BotClient): Promise<Account[]> {
  const { data, error } = await supabase.from("account_balances").select("*").order("name")
  if (error) throw new Error(`no se pudieron leer las cuentas: ${error.message}`)
  return (data ?? []).map(toAccount)
}

/**
 * Inicia sesión y lee las cuentas. `null` si faltan credenciales o el login no
 * anda.
 *
 * La lectura de cuentas hace de prueba de vida del token: es previa a
 * cualquier escritura, así que si el cacheado quedó revocado o vencido antes de
 * tiempo podemos pedir uno nuevo sin riesgo de duplicar el gasto.
 */
export async function connect(): Promise<{ supabase: BotClient; accounts: Account[] } | null> {
  const token = await accessToken()
  if (!token) return null

  try {
    const supabase = clientFor(token)
    return { supabase, accounts: await loadAccounts(supabase) }
  } catch (first) {
    cachedToken = null
    const fresh = await accessToken()
    if (!fresh) throw first
    const supabase = clientFor(fresh)
    return { supabase, accounts: await loadAccounts(supabase) }
  }
}

/** Los movimientos desde un día de Argentina ("2026-12-01"), del más nuevo al más viejo. */
export async function readTransactions(supabase: BotClient, sinceDay: string): Promise<Transaction[]> {
  const { data, error } = await fetchAll((from, to) =>
    supabase
      .from("transactions")
      .select("*")
      .gte("occurred_at", `${sinceDay}T00:00:00-03:00`)
      .order("occurred_at", { ascending: false })
      .order("id")
      .range(from, to)
  )
  if (error) throw new Error(`no se pudieron leer los movimientos: ${error.message}`)
  return (data ?? []).map(toTransaction)
}

async function loadExpenseCategories(supabase: BotClient): Promise<string[]> {
  const { data, error } = await supabase
    .from("categories")
    .select("name")
    .eq("type", "expense")
    .order("name")
  if (error) throw new Error(`no se pudieron leer las categorías: ${error.message}`)
  return (data ?? []).map((row) => row.name)
}

async function readBalance(supabase: BotClient, accountId: string): Promise<number | null> {
  const { data, error } = await supabase
    .from("account_balances")
    .select("balance")
    .eq("id", accountId)
    .single()
  if (error || !data) return null
  return Number(data.balance ?? 0)
}

/** Las reglas primero, el modelo después, y "Otros" si ninguno se define. */
async function pickCategory(note: string, allowed: string[]): Promise<string> {
  if (allowed.length === 0) return FALLBACK_CATEGORY
  if (!note.trim()) return allowed.includes(FALLBACK_CATEGORY) ? FALLBACK_CATEGORY : allowed[0]

  const byRules = matchByRules(note, allowed)
  if (byRules) return byRules

  const { category } = await classifyNote(note, allowed, "expense")
  if (category) return category

  return allowed.includes(FALLBACK_CATEGORY) ? FALLBACK_CATEGORY : allowed[0]
}

export type RegisterResult =
  | { ok: true; category: string; balance: number; transactionId: string | null }
  /** El mensaje del RPC, ya escrito en castellano y para leer. */
  | { ok: false; error: string }

/** La categoría de gasto para una nota, entre las que tiene el usuario. */
export async function chooseExpenseCategory(supabase: BotClient, note: string): Promise<string> {
  return pickCategory(note, await loadExpenseCategories(supabase))
}

/**
 * Registra un gasto ya categorizado con `create_transaction`.
 *
 * Está separado de la categorización, que puede tardar (llama a un modelo),
 * para que quien quiera chequear algo justo antes de escribir, como el control
 * de duplicados de Wallet, lo haga pegado al insert.
 */
export async function writeExpense(
  supabase: BotClient,
  account: Account,
  amount: number,
  note: string,
  category: string
): Promise<RegisterResult> {
  const { data, error } = await supabase.rpc("create_transaction", {
    p_type: "expense",
    p_amount: amount,
    p_account_id: account.id,
    p_category: category,
    p_occurred_at: new Date().toISOString(),
    p_note: note || undefined,
  })

  if (error) {
    console.error("[bot] create_transaction falló:", error.message)
    return { ok: false, error: error.message }
  }

  const balance = await readBalance(supabase, account.id)
  return {
    ok: true,
    category,
    balance: balance ?? account.balance - amount,
    transactionId: data?.id ?? null,
  }
}

/** Categoriza y registra un gasto. */
export async function registerExpense(
  supabase: BotClient,
  account: Account,
  amount: number,
  note: string
): Promise<RegisterResult> {
  return writeExpense(supabase, account, amount, note, await chooseExpenseCategory(supabase, note))
}
