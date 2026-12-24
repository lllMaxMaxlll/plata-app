/**
 * Lo que se puede razonar sin red de un pago con Apple Wallet: leer lo que
 * manda el atajo, entender el importe y decidir a qué cuenta va.
 *
 * El atajo de iOS se dispara con la automatización "Transacción", que entrega
 * tres textos: el importe ("$ 12.345,67"), el comercio y el nombre de la
 * tarjeta tal como figura en Wallet. Esos tres llegan acá por POST.
 *
 * Tres decisiones que conviene tener presentes:
 *
 *  1. **La cuenta sale de la tarjeta, nunca del comercio.** Pasar el pago por
 *     `parseExpenseMessage` haría que un comercio llamado "Mercado Pago" se
 *     quedara con esa cuenta. El comercio es sólo la nota.
 *  2. **El importe viene en el formato regional del teléfono**, que desde acá
 *     no se ve: puede ser "1.234,56" o "1,234.56". El parser acepta los dos y
 *     no reutiliza `toNumber`, que lee "1,234.56" como inválido.
 *  3. **Una compra en otra moneda no se registra.** `create_transaction` toma
 *     la moneda de la cuenta, así que 20 euros en una cuenta en pesos
 *     quedarían como 20 pesos. Mejor avisar que guardar algo falso.
 */

// Imports relativos y con extensión: los tests corren con `node --test`, que
// no resuelve el alias `@/`.
import { normalizeText, MAX_NOTE_LENGTH } from "./categorize.ts"
import { MAX_AMOUNT } from "./expense-message.ts"
import type { Account, Currency } from "./finance-data.ts"

/** Lo que mandó el atajo, ya validado y recortado. */
export interface WalletPayload {
  /** El importe tal cual lo dio Wallet, o un número si el atajo lo convirtió. */
  amount: string | number
  merchant: string
  card: string
  /** Opcional: fuerza la cuenta (nombre o id) e ignora la tarjeta. */
  account: string
}

/**
 * Lee el cuerpo del POST. Acepta los nombres en inglés y en castellano, porque
 * quien arma el diccionario en Atajos es una persona y puede escribir
 * cualquiera de los dos.
 */
export function readWalletPayload(body: unknown): WalletPayload | null {
  if (!body || typeof body !== "object") return null
  const b = body as Record<string, unknown>

  const pick = (...keys: string[]): unknown => {
    for (const key of keys) if (b[key] !== undefined && b[key] !== null) return b[key]
    return undefined
  }
  const text = (value: unknown): string =>
    typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : ""

  const amount = pick("amount", "importe", "monto")
  if (typeof amount !== "string" && typeof amount !== "number") return null
  if (typeof amount === "string" && !amount.trim()) return null

  return {
    amount: typeof amount === "string" ? amount.trim() : amount,
    merchant: text(pick("merchant", "comercio")).slice(0, MAX_NOTE_LENGTH),
    card: text(pick("card", "tarjeta")),
    account: text(pick("account", "cuenta")),
  }
}

export type AmountResult =
  /** `currency` es null cuando el texto no dice la moneda (un "$" suelto). */
  | { status: "ok"; amount: number; currency: Currency | null }
  /** Trae una moneda que la app no maneja: euros, reales, etc. */
  | { status: "foreign"; marker: string }
  /** Negativo: un reintegro o una devolución, que no son gastos. */
  | { status: "negative" }
  | { status: "invalid" }

/** Marcadores de moneda que reconocemos, del más específico al más general. */
const USD_MARKERS = /US\$|U\$S|U\$D|\bUSD\b/i
const ARS_MARKERS = /\bARS\b|AR\$/i
/** Cualquier otro código ISO o símbolo de moneda que no sea un "$" pelado. */
const FOREIGN_MARKERS = /R\$|\$U|[€£¥₩₹₽]|\b[A-Z]{3}\b/i

/**
 * Convierte el importe de Wallet a número y detecta su moneda.
 *
 * Para los separadores, la regla es: si aparecen los dos, el último es el
 * decimal. Si aparece uno solo una vez, es decimal con una o dos cifras detrás
 * y de miles con tres ("1.500" son mil quinientos, en cualquier formato).
 */
export function parseWalletAmount(raw: string | number): AmountResult {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return { status: "invalid" }
    if (raw < 0) return { status: "negative" }
    return checkRange(raw, null)
  }

  // Los espacios duros que usa el formato regional de iOS ("$ 1.234,56").
  const text = raw.replace(/[\s  ]+/g, " ").trim()
  if (!/\d/.test(text)) return { status: "invalid" }

  let currency: Currency | null = null
  if (USD_MARKERS.test(text)) currency = "USD"
  else if (ARS_MARKERS.test(text)) currency = "ARS"
  else {
    const foreign = FOREIGN_MARKERS.exec(text)
    if (foreign) return { status: "foreign", marker: foreign[0] }
  }

  if (/-|−|\(\s*[\d$]/.test(text)) return { status: "negative" }

  // Sacadas las marcas de moneda, una letra que sobre significa que esto no
  // es un importe ("1e999", "12 cuotas").
  const bare = text.replace(USD_MARKERS, "").replace(ARS_MARKERS, "")
  if (/\p{L}/u.test(bare)) return { status: "invalid" }

  const digits = text.replace(/[^\d.,]/g, "")
  const value = toDecimal(digits)
  if (value === null) return { status: "invalid" }
  return checkRange(value, currency)
}

function checkRange(value: number, currency: Currency | null): AmountResult {
  const amount = Math.round(value * 100) / 100
  if (!(amount > 0) || amount > MAX_AMOUNT) return { status: "invalid" }
  return { status: "ok", amount, currency }
}

function toDecimal(raw: string): number | null {
  if (!/^\d[\d.,]*$/.test(raw) || /[.,]$/.test(raw)) return null

  const lastComma = raw.lastIndexOf(",")
  const lastDot = raw.lastIndexOf(".")
  let normalized: string

  if (lastComma !== -1 && lastDot !== -1) {
    const decimal = lastComma > lastDot ? "," : "."
    const thousands = decimal === "," ? "." : ","
    const [integer, fraction, ...rest] = raw.split(decimal)
    if (rest.length || fraction.includes(thousands)) return null
    normalized = `${integer.split(thousands).join("")}.${fraction}`
  } else if (lastComma !== -1 || lastDot !== -1) {
    const sep = lastComma !== -1 ? "," : "."
    const parts = raw.split(sep)
    const tail = parts[parts.length - 1]
    if (parts.length === 2 && tail.length <= 2) normalized = `${parts[0]}.${tail}`
    else if (parts.slice(1).every((p) => p.length === 3)) normalized = parts.join("")
    else return null
  } else {
    normalized = raw
  }

  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null
  const value = Number(normalized)
  return Number.isFinite(value) ? value : null
}

/**
 * Lee `WALLET_CARD_ACCOUNTS`: un JSON que lleva el nombre de cada tarjeta en
 * Wallet a una cuenta de la app, por ejemplo `{"ARQ Visa": "ARQ"}`.
 *
 * Hace falta cuando el nombre de la tarjeta no se parece al de la cuenta. Un
 * JSON roto no debería apagar el registro, así que se ignora y lo dice.
 */
export function parseCardMapping(json: string | undefined): Map<string, string> {
  const mapping = new Map<string, string>()
  if (!json?.trim()) return mapping
  try {
    const parsed = JSON.parse(json) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("no es un objeto")
    for (const [card, account] of Object.entries(parsed)) {
      if (typeof account === "string" && account.trim()) mapping.set(normalizeText(card), account.trim())
    }
  } catch (error) {
    console.error("[wallet] WALLET_CARD_ACCOUNTS no es un JSON válido:", error)
  }
  return mapping
}

export type AccountResolution =
  | { status: "ok"; account: Account }
  | { status: "ambiguous"; candidates: Account[] }
  /** `target` es lo que se buscó, para mostrarlo y que se pueda mapear. */
  | { status: "none"; target: string }

/**
 * Decide la cuenta de un pago. El orden es: la cuenta explícita del atajo, el
 * mapeo de la variable de entorno, y por último el nombre de la tarjeta.
 *
 * Contra las cuentas compara así: id exacto, nombre exacto, y después el
 * nombre de la cuenta como palabras dentro del de la tarjeta ("ARQ" dentro de
 * "ARQ Visa") o al revés. Nunca adivina: si encajan varias, lo devuelve.
 */
export function resolveWalletAccount(
  payload: Pick<WalletPayload, "card" | "account">,
  accounts: Account[],
  mapping: Map<string, string>
): AccountResolution {
  const target = payload.account || mapping.get(normalizeText(payload.card)) || payload.card
  if (!target) return { status: "none", target: "" }

  const byId = accounts.find((a) => a.id === target)
  if (byId) return { status: "ok", account: byId }

  const wanted = normalizeText(target)
  const exact = accounts.filter((a) => normalizeText(a.name) === wanted)
  if (exact.length === 1) return { status: "ok", account: exact[0] }
  if (exact.length > 1) return { status: "ambiguous", candidates: exact }

  const partial = accounts.filter((a) => {
    const name = normalizeText(a.name)
    return containsWords(wanted, name) || containsWords(name, wanted)
  })
  if (partial.length === 1) return { status: "ok", account: partial[0] }
  if (partial.length > 1) return { status: "ambiguous", candidates: partial }

  return { status: "none", target }
}

/** ¿`phrase` aparece en `text` como palabras completas y seguidas? */
function containsWords(text: string, phrase: string): boolean {
  const words = text.split(" ")
  const target = phrase.split(" ")
  if (!target[0]) return false
  for (let i = 0; i + target.length <= words.length; i++) {
    if (target.every((w, j) => words[i + j] === w)) return true
  }
  return false
}

/** Cuánto tiempo atrás buscamos un gasto idéntico antes de registrar. */
export const DUPLICATE_WINDOW_MS = 90_000

/** Tope de los nombres de tarjeta, igual que el check de `wallet_cards`. */
export const MAX_CARD_NAME = 120

/**
 * La clave con la que se reconoce una tarjeta en `wallet_cards`: la misma
 * normalización que usa `resolveWalletAccount`, así un vínculo guardado
 * encaja con la búsqueda sin importar mayúsculas ni acentos.
 */
export function cardKey(name: string): string {
  return normalizeText(name).slice(0, MAX_CARD_NAME)
}

/** Cómo terminó una llamada al atajo; es el enum `wallet_event_status`. */
export type WalletEventStatus =
  | "registered"
  | "asked"
  | "duplicate"
  | "refund"
  | "foreign"
  | "currency_mismatch"
  | "invalid"
  | "no_account"
  | "failed"

/** Etiqueta corta y tono de cada estado, para la bitácora del perfil. */
export const WALLET_STATUS_LABELS: Record<WalletEventStatus, { label: string; tone: "ok" | "warn" | "error" | "muted" }> = {
  registered: { label: "Registrado", tone: "ok" },
  asked: { label: "Preguntado", tone: "warn" },
  duplicate: { label: "Duplicado", tone: "muted" },
  refund: { label: "Reintegro", tone: "muted" },
  foreign: { label: "Otra moneda", tone: "warn" },
  currency_mismatch: { label: "Moneda distinta", tone: "warn" },
  invalid: { label: "Inválido", tone: "error" },
  no_account: { label: "Sin cuenta", tone: "error" },
  failed: { label: "Falló", tone: "error" },
}

/** Lo que la ruta decidió, antes de convertirlo en respuesta y en bitácora. */
export interface WalletOutcome {
  status: WalletEventStatus
  /** La frase para el iPhone (y para la bitácora). */
  message: string
  http: number
  amount?: number
  accountId?: string
  transactionId?: string
}

/**
 * Arma la fila de `wallet_events`. Recorta todo a los topes de la tabla: un
 * texto largo de más no debería hacer fallar el registro de la llamada.
 */
export function walletEventRow(raw: unknown, outcome: WalletOutcome) {
  const body = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
  const text = (max: number, ...keys: string[]): string | null => {
    for (const key of keys) {
      const value = body[key]
      if (typeof value === "string" && value.trim()) return value.trim().slice(0, max)
      if (typeof value === "number" && Number.isFinite(value)) return String(value).slice(0, max)
    }
    return null
  }

  return {
    status: outcome.status,
    card: text(200, "card", "tarjeta"),
    merchant: text(200, "merchant", "comercio"),
    amount_raw: text(100, "amount", "importe", "monto"),
    amount: outcome.amount ?? null,
    account_id: outcome.accountId ?? null,
    transaction_id: outcome.transactionId ?? null,
    message: outcome.message.slice(0, 1000),
  }
}
