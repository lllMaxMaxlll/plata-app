"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import {
  type Account,
  type Currency,
  type Transaction,
  type TransactionType,
  type Category,
  type WatchlistStock,
  type StockTransaction,
  type StockHolding,
  type Vehicle,
  type VehicleLog,
  type DueItem,
  type Goal,
} from "@/lib/finance-data"
import { isAuthRetryableFetchError } from "@supabase/supabase-js"
import { getApiAuthHeaders, getSupabase } from "@/lib/supabase/client"
import { alreadyApplied, createBatcher, type Change, type Loader, type Row } from "@/lib/table-sync"
import { useLoader } from "./use-loader"
import { readLastUser, readSnapshot, writeLastUser, writeSnapshot } from "@/lib/offline-cache"
import { compressAvatar } from "@/lib/compress-avatar"
import { fetchAll } from "@/lib/fetch-all"
import { fxIsStale } from "@/lib/fx-rates"
import {
  fromAccount,
  fromDueItem,
  fromVehicle,
  toAccount,
  toCategory,
  toDueItem,
  toGoal,
  fromGoal,
  toMacroSettings,
  toProjectionSettings,
  fromProjectionSettings,
  toDefaultAccounts,
  fromDefaultAccounts,
  toStockTransaction,
  toTransaction,
  toVehicle,
  toVehicleLog,
  toWatchlistStock,
  vehicleLogExtras,
} from "@/lib/supabase/mappers"

export interface User {
  uid: string
  name: string
  email: string
  emailVerified: boolean
  providerId: string | null
  /** URL pública de la foto de perfil; `null` muestra la inicial. */
  avatarUrl: string | null
}

export interface NewTransactionInput {
  type: TransactionType
  amount: number
  accountId: string
  toAccountId?: string
  toAmount?: number
  exchangeRate?: number
  category: string
  note?: string
  date?: string
}

export interface MacroSettings {
  exchangeRate: number
  annualInflation: number
  annualDevaluation: number
  annualReturn: number
  lastUpdated: string
  rates?: {
    blue: number
    oficial: number
    mep: number
    ccl: number
  }
}

/**
 * La cuenta con la que arranca cada carga, una por moneda. `null` es "sin
 * preferencia": el formulario vuelve a elegir la primera con saldo.
 */
export type DefaultAccounts = Record<Currency, string | null>

/** Parámetros del simulador de Proyecciones. Uno por usuario, en user_settings. */
export interface ProjectionSettings {
  horizonMonths: number
  displayCurrency: Currency
  isRealTerms: boolean
  useRealAccounts: boolean
  monthlySavingsARS: number
  monthlySavingsUSD: number
  /**
   * 'auto': el ahorro sale del historial de movimientos y se recalcula solo.
   * 'manual': lo fijó el usuario y la app no lo toca.
   */
  monthlySavingsSource: "auto" | "manual"
  /** null = todavía no lo tocó; la UI cae al saldo real de las cuentas. */
  manualInitialARS: number | null
  manualInitialUSD: number | null
  annualReturnARS: number
  annualReturnUSD: number
}

interface FinanceContextValue {
  user: User | null
  loading: boolean
  login: (email: string, password?: string, isSignUp?: boolean) => Promise<void>
  logout: () => Promise<void>
  sendPasswordResetLink: (email: string) => Promise<void>
  changePassword: (currentPassword?: string, newPassword?: string) => Promise<void>
  sendEmailVerificationLink: () => Promise<void>
  reloadUser: () => Promise<void>
  /** `avatar: null` borra la foto; sin `avatar` no se toca. */
  updateProfile: (changes: { name?: string; avatar?: File | null }) => Promise<void>

  accounts: Account[]
  transactions: Transaction[]
  categories: Category[]

  addTransaction: (input: NewTransactionInput) => Promise<void>
  updateTransaction: (id: string, input: NewTransactionInput) => Promise<void>
  deleteTransaction: (id: string) => Promise<void>
  addAccount: (input: Omit<Account, "id">) => Promise<void>
  updateAccount: (id: string, input: Partial<Omit<Account, "id">>) => Promise<void>
  deleteAccount: (id: string) => Promise<void>

  addCategory: (name: string, type: "income" | "expense", color: string) => Promise<void>
  updateCategory: (id: string, name: string, color: string) => Promise<void>
  deleteCategory: (id: string) => Promise<void>
  setCategoryFixed: (id: string, isFixed: boolean) => Promise<void>
  /** `ratio`: acciones nuevas por cada una vieja. `effectiveOn`: "2026-11-20". */
  applyStockSplit: (symbol: string, ratio: number, effectiveOn: string) => Promise<void>

  getAccount: (id: string) => Account | undefined
  totalsByCurrency: Record<Currency, number>

  watchlist: WatchlistStock[]
  stockTransactions: StockTransaction[]
  stockPrices: Record<string, { price: number; change: number; name: string }>
  holdings: StockHolding[]
  portfolioTotalValue: number
  portfolioTotalProfitLoss: number
  portfolioTotalProfitLossPercent: number
  addWatchlistStock: (symbol: string) => Promise<void>
  removeWatchlistStock: (symbol: string) => Promise<void>
  executeStockTransaction: (input: {
    symbol: string
    type: "buy" | "sell"
    shares: number
    price: number
    date: string
    accountId: string
  }) => Promise<void>

  vehicles: Vehicle[]
  vehicleLogs: VehicleLog[]
  addVehicle: (input: Omit<Vehicle, "id" | "createdAt">) => Promise<void>
  updateVehicle: (id: string, input: Partial<Omit<Vehicle, "id" | "createdAt">>) => Promise<void>
  deleteVehicle: (id: string) => Promise<void>
  addVehicleLog: (input: Omit<VehicleLog, "id" | "transactionId">) => Promise<void>
  updateVehicleLog: (id: string, input: Omit<VehicleLog, "id">) => Promise<void>
  deleteVehicleLog: (id: string) => Promise<void>

  dueItems: DueItem[]
  addDueItem: (input: Omit<DueItem, "id" | "createdAt">) => Promise<void>
  updateDueItem: (id: string, input: Partial<Omit<DueItem, "id">>) => Promise<void>
  deleteDueItem: (id: string) => Promise<void>
  markDueItemAsPaid: (
    id: string,
    registerTx?: { accountId: string; amount?: number; category?: string; note?: string }
  ) => Promise<void>
  markDueItemAsPending: (id: string) => Promise<void>

  macroSettings: MacroSettings
  /** true una vez que se leyó user_settings; antes, macroSettings son defaults. */
  settingsLoaded: boolean
  /**
   * true cuando ya se leyeron cuentas y movimientos. Sin esto, una pantalla que
   * derive algo de los saldos lo calcula sobre un array vacío y guarda ceros.
   */
  dataLoaded: boolean
  /** Alguna tabla no se pudo releer: lo que se ve puede estar viejo. */
  syncFailed: boolean
  retrySync: () => Promise<void>
  updateMacroSettings: (settings: Partial<MacroSettings>) => Promise<void>
  syncMacroFromApi: () => Promise<MacroSettings>

  projectionSettings: ProjectionSettings
  updateProjectionSettings: (settings: Partial<ProjectionSettings>) => void

  /** Ids de cuentas que todavía existen; una borrada ya vuelve como `null`. */
  defaultAccounts: DefaultAccounts
  setDefaultAccount: (currency: Currency, accountId: string | null) => void

  goals: Goal[]
  addGoal: (goal: Omit<Goal, "id" | "priority">) => Promise<void>
  updateGoal: (id: string, changes: Partial<Goal>) => Promise<void>
  deleteGoal: (id: string) => Promise<void>
  reorderGoals: (orderedIds: string[]) => Promise<void>
}

const FinanceContext = createContext<FinanceContextValue | null>(null)

const SETTINGS_PERSIST_DELAY_MS = 600

/** Ventana para juntar avisos de Realtime antes de releer. */
const REALTIME_BATCH_MS = 300

const PRICES_REFRESH_MS = 30_000

const AVATAR_BUCKET = "avatars"
/** Una foto por usuario, siempre en la misma ruta: reemplazarla es un upsert. */
const avatarPath = (uid: string) => `${uid}/avatar`

const DEFAULT_PROJECTION_SETTINGS: ProjectionSettings = {
  horizonMonths: 36,
  displayCurrency: "USD",
  isRealTerms: true,
  useRealAccounts: true,
  monthlySavingsARS: 0,
  monthlySavingsUSD: 0,
  monthlySavingsSource: "auto",
  manualInitialARS: null,
  manualInitialUSD: null,
  annualReturnARS: 45,
  annualReturnUSD: 8,
}

const NO_DEFAULT_ACCOUNTS: DefaultAccounts = { ARS: null, USD: null }

const DEFAULT_MACRO_SETTINGS: MacroSettings = {
  exchangeRate: 1250,
  annualInflation: 45,
  annualDevaluation: 40,
  annualReturn: 12,
  lastUpdated: "",
  rates: { blue: 1250, oficial: 980, mep: 1240, ccl: 1255 },
}

const DEFAULT_CATEGORIES: Omit<Category, "id" | "isFixed">[] = [
  { name: "Comida", type: "expense", color: "var(--chart-1)" },
  { name: "Servicios", type: "expense", color: "var(--chart-2)" },
  { name: "Transporte", type: "expense", color: "var(--chart-3)" },
  { name: "Alquiler", type: "expense", color: "var(--chart-4)" },
  { name: "Otros", type: "expense", color: "var(--chart-5)" },
  { name: "Salario", type: "income", color: "oklch(0.76 0.16 156)" },
  { name: "Efectivo", type: "income", color: "oklch(0.78 0.15 75)" },
  { name: "Inversiones", type: "income", color: "oklch(0.7 0.13 230)" },
  { name: "Trabajo Extra", type: "income", color: "oklch(0.66 0.18 350)" },
]

/** Postgres devuelve mensajes útiles; los errores de red no. */
function fail(error: { message?: string } | null, fallback: string): never {
  throw new Error(error?.message || fallback)
}

const isJwtError = (error: { message?: string; code?: string } | null) =>
  Boolean(error && (/jwt/i.test(error.message ?? "") || error.code === "PGRST301"))

/**
 * Reintenta una lectura cuando el token es rechazado.
 *
 * El token lo emite GoTrue y lo valida PostgREST: son servicios distintos, y si
 * el que valida va unos segundos atrás, un token recién emitido le parece "del
 * futuro" y lo rechaza. Dura lo que tarda en alinearse, pero sin reintento deja
 * una tabla vacía hasta el próximo evento de realtime — en una app de finanzas,
 * una pantalla a medio cargar es peor que una lenta.
 *
 * Si el token está vencido hay que pedir uno nuevo; si es del futuro, pedir otro
 * lo empeora (vendría con una fecha todavía más adelantada), así que sólo se
 * espera y se reintenta con el mismo.
 */
async function withAuthRetry<T>(
  supabase: ReturnType<typeof getSupabase>,
  run: () => PromiseLike<{ data: T; error: any }>
): Promise<{ data: T; error: any }> {
  const first = await run()
  if (!isJwtError(first.error)) return first

  if (/expired/i.test(first.error?.message ?? "")) {
    await supabase.auth.refreshSession()
  } else {
    await new Promise((resolve) => setTimeout(resolve, 1200))
  }
  return run()
}

export function FinanceProvider({ children }: { children: ReactNode }) {
  const supabase = getSupabase()

  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [transactions, setTransactions] = useState<Transaction[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [watchlist, setWatchlist] = useState<WatchlistStock[]>([])
  const [stockTransactions, setStockTransactions] = useState<StockTransaction[]>([])
  const [stockPrices, setStockPrices] = useState<Record<string, { price: number; change: number; name: string }>>({})
  const [vehicles, setVehicles] = useState<Vehicle[]>([])
  const [vehicleLogs, setVehicleLogs] = useState<VehicleLog[]>([])
  const [dueItems, setDueItems] = useState<DueItem[]>([])
  const [macroSettings, setMacroSettings] = useState<MacroSettings>(DEFAULT_MACRO_SETTINGS)
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  // A diferencia de settingsLoaded, no alcanza con la copia guardada en el dispositivo.
  const [settingsFresh, setSettingsFresh] = useState(false)
  const [dataLoaded, setDataLoaded] = useState(false)
  const [projectionSettings, setProjectionSettings] = useState<ProjectionSettings>(
    DEFAULT_PROJECTION_SETTINGS
  )
  const [storedDefaultAccounts, setStoredDefaultAccounts] = useState<DefaultAccounts>(NO_DEFAULT_ACCOUNTS)
  const [goals, setGoals] = useState<Goal[]>([])
  const [syncFailed, setSyncFailed] = useState(false)

  // Espejo síncrono de las preferencias. La fila que sube a Supabase se arma a
  // partir del estado anterior; leyéndolo del closure, dos cambios seguidos (un
  // slider, por ejemplo) subían el segundo pisando al primero.
  const macroSettingsRef = useRef<MacroSettings>(DEFAULT_MACRO_SETTINGS)
  const projectionSettingsRef = useRef<ProjectionSettings>(DEFAULT_PROJECTION_SETTINGS)
  const defaultAccountsRef = useRef<DefaultAccounts>(NO_DEFAULT_ACCOUNTS)

  const applyMacroSettings = useCallback((next: MacroSettings) => {
    macroSettingsRef.current = next
    setMacroSettings(next)
  }, [])

  const applyProjectionSettings = useCallback((next: ProjectionSettings) => {
    projectionSettingsRef.current = next
    setProjectionSettings(next)
  }, [])

  const applyDefaultAccounts = useCallback((next: DefaultAccounts) => {
    defaultAccountsRef.current = next
    setStoredDefaultAccounts((current) => (current.ARS === next.ARS && current.USD === next.USD ? current : next))
  }, [])

  // Lo que hay que saber para que releer las preferencias no pise un cambio
  // local que todavía no terminó de subir.
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const settingsEditsRef = useRef(0)
  const settingsWritesRef = useRef(0)

  const uid = user?.uid

  // persistSettings corre desde un timer y desde el cleanup del efecto de
  // visibilidad, donde el closure puede estar viejo.
  const uidRef = useRef<string | undefined>(uid)
  useEffect(() => {
    uidRef.current = uid
  }, [uid])

  // Guarda la copia offline de una tabla, salvo que la sesión haya cambiado
  // mientras volvía la respuesta: después de un logout no se escribe nada.
  const keepSnapshot = useCallback((key: string, owner: string | undefined, value: unknown) => {
    if (owner && owner === uidRef.current) writeSnapshot(key, owner, value)
  }, [])

  // ---------------------------------------------------------------------------
  // Autenticación
  // ---------------------------------------------------------------------------

  useEffect(() => {
    let alive = true

    const mapUser = (u: any): User | null => {
      if (!u) return null
      return {
        uid: u.id,
        // `profile_*` es lo que el usuario eligió en Yo. Las claves de Google
        // (`full_name`, `avatar_url`) no sirven para eso: el proveedor las
        // vuelve a escribir en cada login.
        name:
          u.user_metadata?.profile_name ||
          u.user_metadata?.full_name ||
          u.user_metadata?.name ||
          u.email?.split("@")[0] ||
          "Usuario",
        email: u.email || "",
        emailVerified: Boolean(u.email_confirmed_at || u.confirmed_at),
        providerId: u.app_metadata?.provider ?? null,
        avatarUrl:
          u.user_metadata?.profile_avatar_url === undefined
            ? (u.user_metadata?.avatar_url ?? null)
            : u.user_metadata.profile_avatar_url,
      }
    }

    // getSession() sólo lee lo que hay guardado en el navegador: una sesión
    // revocada, vencida o de un usuario borrado la da por buena. getUser() la
    // valida contra el servidor, que es lo único que sirve para decidir si
    // alguien está realmente adentro.
    // El último usuario queda guardado para poder entrar sin conexión
    const applyUser = (next: User | null) => {
      writeLastUser(next)
      // Supabase avisa la sesión de nuevo en cada vuelta a la app: si es la misma
      // persona, un objeto nuevo volvería a dibujar todas las pantallas.
      setUser((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next))
    }

    const validateUser = () => supabase.auth.getUser().then(async ({ data, error }) => {
      if (!alive) return
      if (isAuthRetryableFetchError(error)) {
        // Sin red no hay contra quién validar, y eso no dice nada de la sesión:
        // cerrarla dejaría a alguien sin acceso a sus datos guardados sólo por
        // abrir la app en el subte. Se sigue con lo que hay en el dispositivo y
        // al volver la red Supabase refresca el token (o avisa SIGNED_OUT).
        if (alive) setUser(readLastUser<User>())
      } else if (error || !data.user) {
        const { data: local } = await supabase.auth.getSession()
        if (local.session) await supabase.auth.signOut()
        if (alive) applyUser(null)
      } else {
        applyUser(mapUser(data.user))
      }
      if (alive) setLoading(false)
    })

    if (!navigator.onLine) {
      setUser(readLastUser<User>())
      setLoading(false)
    } else {
      void validateUser()
    }
    const onReconnect = () => { void validateUser() }
    window.addEventListener("online", onReconnect)

    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (!alive) return
      // Offline con el token vencido, la sesión inicial llega vacía aunque siga
      // guardada: quién está adentro lo decide getUser() de arriba.
      if (event === "INITIAL_SESSION" && !session) return
      applyUser(mapUser(session?.user))
      setLoading(false)

      // El enlace de recuperación crea una sesión válida, así que sin esto el
      // usuario entra a la app y nunca llega a elegir contraseña. Redirigimos
      // acá y no sólo con el redirectTo del mail, porque si la URL no está en la
      // lista de Redirect URLs del proyecto, Supabase la ignora y manda al inicio.
      if (event === "PASSWORD_RECOVERY" && typeof window !== "undefined") {
        if (!window.location.pathname.startsWith("/auth/update-password")) {
          window.location.assign("/auth/update-password")
        }
      }
    })

    return () => {
      alive = false
      window.removeEventListener("online", onReconnect)
      sub.subscription.unsubscribe()
    }
  }, [supabase])

  // ---------------------------------------------------------------------------
  // Carga de datos
  //
  // Con un par de cientos de filas, releer una tabla entera cuando cambia sale
  // más barato —y es mucho menos frágil— que reconstruir el estado a partir de
  // los eventos fila por fila. Los saldos, además, salen de una vista: Postgres
  // no publica vistas, así que ante cualquier movimiento hay que releerlos igual.
  // ---------------------------------------------------------------------------

  // Filas tal como llegaron, para saber si un aviso de Realtime trae algo nuevo.
  const rawRowsRef = useRef<Record<string, Row[]>>({})
  const lastReadRef = useRef<Record<string, string>>({})
  const failedTablesRef = useRef(new Set<string>())

  const markTable = useCallback((key: string, failed: boolean) => {
    if (failed) failedTablesRef.current.add(key)
    else failedTablesRef.current.delete(key)
    setSyncFailed(failedTablesRef.current.size > 0)
  }, [])

  /** Lee una tabla. `undefined` si falló o si la sesión cambió mientras volvía. */
  const readTable = useCallback(
    async <T,>(
      key: string,
      label: string,
      run: () => PromiseLike<{ data: T; error: any }>
    ): Promise<{ owner: string; data: T; changed: boolean } | undefined> => {
      const owner = uidRef.current
      if (!owner) return undefined
      const { data, error } = await withAuthRetry(supabase, run)
      // Los datos de una sesión cerrada no se muestran ni se guardan.
      if (owner !== uidRef.current) return undefined
      markTable(key, Boolean(error))
      if (error) {
        console.error(`No se pudieron leer ${label}:`, error.message)
        return undefined
      }
      if (Array.isArray(data)) rawRowsRef.current[key] = data
      // Casi todas las relecturas traen lo mismo: sin cambios no se redibuja nada
      // ni se vuelve a escribir la copia offline.
      const serialized = JSON.stringify(data)
      const changed = lastReadRef.current[key] !== serialized
      lastReadRef.current[key] = serialized
      return { owner, data, changed }
    },
    [supabase, markTable]
  )

  const accountsLoader = useLoader(useCallback(async () => {
    const result = await readTable("accounts", "las cuentas", () =>
      supabase.from("account_balances").select("*").order("name")
    )
    if (!result?.changed) return
    const rows = (result.data ?? []).map(toAccount)
    setAccounts(rows)
    keepSnapshot("accounts", result.owner, rows)
  }, [supabase, readTable, keepSnapshot]))

  const transactionsLoader = useLoader(useCallback(async () => {
    const result = await readTable("transactions", "los movimientos", () =>
      fetchAll((from, to) =>
        supabase.from("transactions").select("*").order("occurred_at", { ascending: false }).order("id").range(from, to)
      )
    )
    if (!result?.changed) return
    const rows = (result.data ?? []).map(toTransaction)
    setTransactions(rows)
    keepSnapshot("transactions", result.owner, rows)
  }, [supabase, readTable, keepSnapshot]))

  const categoriesLoader = useLoader(useCallback(async () => {
    const result = await readTable("categories", "las categorías", () =>
      supabase.from("categories").select("*").order("name")
    )
    if (!result) return
    if (!result.changed) return result.data ?? []
    const rows = (result.data ?? []).map(toCategory)
    setCategories(rows)
    keepSnapshot("categories", result.owner, rows)
    return result.data ?? []
  }, [supabase, readTable, keepSnapshot]))

  const vehiclesLoader = useLoader(useCallback(async () => {
    const result = await readTable("vehicles", "los vehículos", () =>
      supabase.from("vehicles").select("*").order("created_at", { ascending: false })
    )
    if (!result?.changed) return
    const rows = (result.data ?? []).map(toVehicle)
    setVehicles(rows)
    keepSnapshot("vehicles", result.owner, rows)
  }, [supabase, readTable, keepSnapshot]))

  const vehicleLogsLoader = useLoader(useCallback(async () => {
    const result = await readTable("vehicleLogs", "los registros de vehículo", () =>
      fetchAll((from, to) =>
        supabase.from("vehicle_logs").select("*").order("occurred_at", { ascending: false }).order("id").range(from, to)
      )
    )
    if (!result?.changed) return
    const rows = (result.data ?? []).map(toVehicleLog)
    setVehicleLogs(rows)
    keepSnapshot("vehicleLogs", result.owner, rows)
  }, [supabase, readTable, keepSnapshot]))

  const dueItemsLoader = useLoader(useCallback(async () => {
    const result = await readTable("dueItems", "los vencimientos", () =>
      supabase.from("due_items").select("*").order("due_date")
    )
    if (!result?.changed) return
    const rows = (result.data ?? []).map(toDueItem)
    setDueItems(rows)
    keepSnapshot("dueItems", result.owner, rows)
  }, [supabase, readTable, keepSnapshot]))

  const stockTradesLoader = useLoader(useCallback(async () => {
    const result = await readTable("stockTransactions", "las operaciones", () =>
      fetchAll((from, to) =>
        supabase.from("stock_trades").select("*").order("occurred_at", { ascending: false }).order("id").range(from, to)
      )
    )
    if (!result?.changed) return
    const rows = (result.data ?? []).map(toStockTransaction)
    setStockTransactions(rows)
    keepSnapshot("stockTransactions", result.owner, rows)
  }, [supabase, readTable, keepSnapshot]))

  const watchlistLoader = useLoader(useCallback(async () => {
    const result = await readTable("watchlist", "las acciones seguidas", () =>
      supabase.from("watchlist").select("*").order("symbol")
    )
    if (!result?.changed) return
    const rows = (result.data ?? []).map(toWatchlistStock)
    setWatchlist(rows)
    keepSnapshot("watchlist", result.owner, rows)
  }, [supabase, readTable, keepSnapshot]))

  const applySettingsRow = useCallback(
    (row: Parameters<typeof toMacroSettings>[0]) => {
      applyMacroSettings({ ...macroSettingsRef.current, ...toMacroSettings(row) })
      applyProjectionSettings(toProjectionSettings(row))
      applyDefaultAccounts(toDefaultAccounts(row))
    },
    [applyMacroSettings, applyProjectionSettings, applyDefaultAccounts]
  )

  const settingsLoader = useLoader(useCallback(async () => {
    const edits = settingsEditsRef.current
    const result = await readTable("settings", "las preferencias", () =>
      supabase.from("user_settings").select("*").maybeSingle()
    )
    if (!result) return
    // Lo que se está editando acá es más nuevo que lo que acaba de llegar. Al
    // guardarse, el aviso de Realtime vuelve a traer la fila.
    const localIsNewer =
      edits !== settingsEditsRef.current || persistTimerRef.current !== null || settingsWritesRef.current > 0
    // Lo que no se aplicó tiene que poder aplicarse en la próxima lectura.
    if (localIsNewer) delete lastReadRef.current.settings
    else if (result.data && result.changed) {
      applySettingsRow(result.data)
      keepSnapshot("settings", result.owner, result.data)
    }
    setSettingsLoaded(true)
    setSettingsFresh(true)
  }, [supabase, readTable, applySettingsRow, keepSnapshot]))

  const goalsLoader = useLoader(useCallback(async () => {
    const result = await readTable("goals", "las metas", () =>
      supabase
        .from("goals")
        .select("*")
        .order("priority", { ascending: true })
        .order("created_at", { ascending: true })
    )
    if (!result?.changed) return
    const rows = (result.data ?? []).map(toGoal)
    setGoals(rows)
    keepSnapshot("goals", result.owner, rows)
  }, [supabase, readTable, keepSnapshot]))

  const loadAccounts = accountsLoader.load
  const loadTransactions = transactionsLoader.load
  const loadCategories = categoriesLoader.load
  const loadVehicles = vehiclesLoader.load
  const loadVehicleLogs = vehicleLogsLoader.load
  const loadDueItems = dueItemsLoader.load
  const loadStockTrades = stockTradesLoader.load
  const loadWatchlist = watchlistLoader.load
  const loadSettings = settingsLoader.load
  const loadGoals = goalsLoader.load

  /** Relee todo. Lo que ya se esté leyendo no se duplica. */
  const loadAll = useCallback(
    () =>
      Promise.all([
        loadAccounts(),
        loadTransactions(),
        loadCategories(),
        loadVehicles(),
        loadVehicleLogs(),
        loadDueItems(),
        loadStockTrades(),
        loadWatchlist(),
        loadSettings(),
        loadGoals(),
      ]),
    [
      loadAccounts,
      loadTransactions,
      loadCategories,
      loadVehicles,
      loadVehicleLogs,
      loadDueItems,
      loadStockTrades,
      loadWatchlist,
      loadSettings,
      loadGoals,
    ]
  )

  const retrySync = useCallback(async () => {
    await loadAll()
  }, [loadAll])

  // Alta de las categorías por defecto la primera vez
  const seedCategories = useCallback(async () => {
    if (!uid) return
    const { error } = await supabase
      .from("categories")
      .insert(DEFAULT_CATEGORIES.map((c) => ({ ...c, user_id: uid })))
    if (error) console.error("No se pudieron crear las categorías por defecto:", error.message)
    else await loadCategories()
  }, [supabase, uid, loadCategories])

  useEffect(() => {
    if (!uid) {
      setAccounts([])
      setTransactions([])
      setCategories([])
      setWatchlist([])
      setStockTransactions([])
      setStockPrices({})
      setVehicles([])
      setVehicleLogs([])
      setDueItems([])
      applyMacroSettings(DEFAULT_MACRO_SETTINGS)
      applyProjectionSettings(DEFAULT_PROJECTION_SETTINGS)
      applyDefaultAccounts(NO_DEFAULT_ACCOUNTS)
      setGoals([])
      rawRowsRef.current = {}
      lastReadRef.current = {}
      failedTablesRef.current.clear()
      setSyncFailed(false)
      setSettingsLoaded(false)
      setSettingsFresh(false)
      setDataLoaded(false)
      return
    }

    let alive = true

    // Primero lo último guardado, así la app abre al toque y también sin red;
    // la relectura de abajo lo reemplaza apenas contesta Supabase.
    const restore = <T,>(key: string, apply: (value: T) => void) => {
      const value = readSnapshot<T>(key, uid)
      if (value === undefined) return false
      apply(value)
      return true
    }
    const restored = [
      restore("accounts", setAccounts),
      restore("transactions", setTransactions),
      restore("categories", setCategories),
      restore("vehicles", setVehicles),
      restore("vehicleLogs", setVehicleLogs),
      restore("dueItems", setDueItems),
      restore("stockTransactions", setStockTransactions),
      restore("watchlist", setWatchlist),
      restore("goals", setGoals),
    ].some(Boolean)
    const cachedSettings = readSnapshot<Parameters<typeof applySettingsRow>[0]>("settings", uid)
    if (cachedSettings) {
      applySettingsRow(cachedSettings)
      setSettingsLoaded(true)
    }
    if (restored) setDataLoaded(true)

    loadAll().then((results) => {
      if (!alive) return
      setDataLoaded(true)
      const cats = results[2]
      if (Array.isArray(cats) && cats.length === 0) seedCategories()
    })

    return () => {
      alive = false
    }
  }, [
    uid,
    loadAll,
    seedCategories,
    applySettingsRow,
    applyMacroSettings,
    applyProjectionSettings,
    applyDefaultAccounts,
  ])

  // ---------------------------------------------------------------------------
  // Realtime
  // ---------------------------------------------------------------------------

  useEffect(() => {
    if (!uid) return

    let alive = true

    const reloadUnlessApplied = async (key: string, loader: Loader<unknown>, changes: Change[]) => {
      await loader.idle()
      if (!alive || alreadyApplied(rawRowsRef.current[key], changes)) return
      await loader.load()
    }

    const tables: Record<string, (changes: Change[]) => void> = {
      accounts: (changes) => void reloadUnlessApplied("accounts", accountsLoader, changes),
      // Un movimiento cambia el saldo, que sale de una vista. Los saldos se
      // releen siempre: tener la fila no dice con qué foto se calcularon.
      transactions: (changes) => {
        void reloadUnlessApplied("transactions", transactionsLoader, changes)
        void accountsLoader.load()
      },
      categories: (changes) => void reloadUnlessApplied("categories", categoriesLoader, changes),
      vehicles: (changes) => void reloadUnlessApplied("vehicles", vehiclesLoader, changes),
      vehicle_logs: (changes) => void reloadUnlessApplied("vehicleLogs", vehicleLogsLoader, changes),
      due_items: (changes) => void reloadUnlessApplied("dueItems", dueItemsLoader, changes),
      stock_trades: (changes) => void reloadUnlessApplied("stockTransactions", stockTradesLoader, changes),
      watchlist: () => void watchlistLoader.load(),
      user_settings: () => void settingsLoader.load(),
      goals: (changes) => void reloadUnlessApplied("goals", goalsLoader, changes),
    }

    const batcher = createBatcher<{ table: string; change: Change }>(REALTIME_BATCH_MS, (batch) => {
      const byTable = new Map<string, Change[]>()
      for (const { table, change } of batch) byTable.set(table, [...(byTable.get(table) ?? []), change])
      for (const [table, changes] of byTable) tables[table](changes)
    })

    // El stream puede perder eventos si el dispositivo estuvo dormido o sin red:
    // al volver al foco se relee todo antes de confiar en lo que hay en pantalla.
    const resync = () => {
      if (alive && document.visibilityState === "visible") void loadAll()
    }

    // Los canales vuelven casi juntos: alcanza con releer una vez.
    const rejoins = createBatcher<string>(REALTIME_BATCH_MS, resync)

    const subscribe = (name: string, names: string[]) => {
      let channel = supabase.channel(`${name}:${uid}`)
      for (const table of names) {
        channel = channel.on(
          "postgres_changes" as any,
          { event: "*", schema: "public", table, filter: `user_id=eq.${uid}` },
          (change: any) => batcher.push({ table, change })
        )
      }
      // Lo que pasó mientras el canal estuvo caído no se vuelve a emitir.
      let joinedBefore = false
      return channel.subscribe((status) => {
        if (status !== "SUBSCRIBED") return
        if (joinedBefore) rejoins.push(name)
        joinedBefore = true
      })
    }

    // Las metas van aparte: Realtime rechaza el canal entero si una de sus tablas
    // no está publicada, y ésta depende de 20261225120000_goals_realtime.sql.
    const channels = [
      subscribe("plata", Object.keys(tables).filter((table) => table !== "goals")),
      subscribe("plata-metas", ["goals"]),
    ]

    document.addEventListener("visibilitychange", resync)
    window.addEventListener("online", resync)

    return () => {
      alive = false
      batcher.cancel()
      rejoins.cancel()
      document.removeEventListener("visibilitychange", resync)
      window.removeEventListener("online", resync)
      for (const channel of channels) void supabase.removeChannel(channel)
    }
  }, [
    supabase,
    uid,
    loadAll,
    accountsLoader,
    transactionsLoader,
    categoriesLoader,
    vehiclesLoader,
    vehicleLogsLoader,
    dueItemsLoader,
    stockTradesLoader,
    watchlistLoader,
    settingsLoader,
    goalsLoader,
  ])

  // ---------------------------------------------------------------------------
  // Sesión
  // ---------------------------------------------------------------------------

  const login = useCallback(
    async (email: string, password?: string, isSignUp?: boolean) => {
      if (!password) throw new Error("La contraseña es requerida.")
      const { error } = isSignUp
        ? await supabase.auth.signUp({ email, password })
        : await supabase.auth.signInWithPassword({ email, password })
      if (error) fail(error, "No se pudo iniciar sesión.")
    },
    [supabase]
  )

  const logout = useCallback(async () => {
    // Sin red, el signOut global falla y deja la sesión puesta: offline sólo se
    // puede cerrar la de este dispositivo.
    await supabase.auth.signOut(navigator.onLine ? undefined : { scope: "local" })
    const { clearUserScopedStorage } = await import("@/lib/user-storage")
    clearUserScopedStorage()
  }, [supabase])

  const sendPasswordResetLink = useCallback(
    async (email: string) => {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo:
          typeof window !== "undefined" ? `${window.location.origin}/auth/update-password` : undefined,
      })
      if (error) fail(error, "No se pudo enviar el correo de recuperación.")
    },
    [supabase]
  )

  const changePassword = useCallback(
    async (currentPassword?: string, newPassword?: string) => {
      if (!newPassword) throw new Error("La nueva contraseña es requerida.")
      if (!user?.email) throw new Error("Usuario no autenticado.")

      // Supabase no tiene reautenticación con contraseña: se verifica iniciando
      // sesión otra vez antes de permitir el cambio.
      if (currentPassword) {
        const { error } = await supabase.auth.signInWithPassword({
          email: user.email,
          password: currentPassword,
        })
        if (error) throw new Error("La contraseña actual no es correcta.")
      }

      const { error } = await supabase.auth.updateUser({ password: newPassword })
      if (error) fail(error, "No se pudo cambiar la contraseña.")
    },
    [supabase, user]
  )

  const sendEmailVerificationLink = useCallback(async () => {
    if (!user?.email) throw new Error("Usuario no autenticado.")
    const { error } = await supabase.auth.resend({ type: "signup", email: user.email })
    if (error) fail(error, "No se pudo reenviar la verificación.")
  }, [supabase, user])

  const reloadUser = useCallback(async () => {
    const { data, error } = await supabase.auth.getUser()
    if (error || !data.user) return
    setUser((prev) =>
      prev ? { ...prev, emailVerified: Boolean(data.user.email_confirmed_at), email: data.user.email || prev.email } : prev
    )
  }, [supabase])

  // El perfil vive en user_metadata, que el usuario puede editar: sirve para
  // mostrar, nunca para autorizar. onAuthStateChange trae el usuario
  // actualizado (USER_UPDATED), así que no hace falta tocar el estado acá.
  const updateProfile = useCallback(
    async (changes: { name?: string; avatar?: File | null }) => {
      if (!uid) throw new Error("Usuario no autenticado.")
      const data: Record<string, string | null> = {}

      if (changes.name !== undefined) {
        const name = changes.name.trim()
        if (!name) throw new Error("El nombre no puede quedar vacío.")
        data.profile_name = name.slice(0, 60)
      }

      if (changes.avatar === null) {
        const { error } = await supabase.storage.from(AVATAR_BUCKET).remove([avatarPath(uid)])
        if (error) fail(error, "No se pudo borrar la foto.")
        data.profile_avatar_url = null
      } else if (changes.avatar) {
        const blob = await compressAvatar(changes.avatar)
        const path = avatarPath(uid)
        const { error } = await supabase.storage
          .from(AVATAR_BUCKET)
          .upload(path, blob, { upsert: true, contentType: blob.type, cacheControl: "3600" })
        if (error) fail(error, "No se pudo subir la foto.")
        const { data: pub } = supabase.storage.from(AVATAR_BUCKET).getPublicUrl(path)
        // La ruta no cambia al reemplazarla: sin esto el navegador y el CDN
        // seguirían mostrando la foto anterior.
        data.profile_avatar_url = `${pub.publicUrl}?v=${Date.now()}`
      }

      if (Object.keys(data).length === 0) return
      const { error } = await supabase.auth.updateUser({ data })
      if (error) fail(error, "No se pudo guardar el perfil.")
    },
    [supabase, uid]
  )

  // ---------------------------------------------------------------------------
  // Cuentas
  // ---------------------------------------------------------------------------

  const getAccount = useCallback((id: string) => accounts.find((a) => a.id === id), [accounts])

  const addAccount = useCallback(
    async (input: Omit<Account, "id">) => {
      if (!uid) throw new Error("Usuario no autenticado.")
      const { error } = await supabase.from("accounts").insert({
        user_id: uid,
        name: input.name,
        currency: input.currency,
        kind: input.kind,
        initial_balance: input.balance,
      })
      if (error) fail(error, "No se pudo crear la cuenta.")
      await loadAccounts()
    },
    [supabase, uid, loadAccounts]
  )

  const updateAccount = useCallback(
    async (id: string, input: Partial<Omit<Account, "id">>) => {
      if (!uid) throw new Error("Usuario no autenticado.")
      const row = fromAccount(input)

      // El saldo es derivado: para que la cuenta muestre el número que el usuario
      // escribió, hay que corregir el saldo de arranque por la diferencia.
      if (input.balance !== undefined) {
        const actual = accounts.find((a) => a.id === id)
        const { data } = await supabase.from("accounts").select("initial_balance").eq("id", id).single()
        const movimientos = (actual?.balance ?? 0) - Number(data?.initial_balance ?? 0)
        row.initial_balance = Math.round((input.balance - movimientos) * 100) / 100
      }

      const { error } = await supabase.from("accounts").update(row).eq("id", id)
      if (error) fail(error, "No se pudo actualizar la cuenta.")
      await loadAccounts()
    },
    [supabase, uid, accounts, loadAccounts]
  )

  const deleteAccount = useCallback(
    async (id: string) => {
      const { error } = await supabase.from("accounts").delete().eq("id", id)
      if (error) fail(error, "No se pudo eliminar la cuenta.")
      await Promise.all([loadAccounts(), loadTransactions()])
    },
    [supabase, loadAccounts, loadTransactions]
  )

  // ---------------------------------------------------------------------------
  // Movimientos
  // ---------------------------------------------------------------------------

  const addTransaction = useCallback(
    async (input: NewTransactionInput) => {
      const { error } = await supabase.rpc("create_transaction", {
        p_type: input.type,
        p_amount: input.amount,
        p_account_id: input.accountId,
        p_category: input.category,
        p_occurred_at: input.date ?? new Date().toISOString(),
        p_to_account_id: input.toAccountId ?? undefined,
        p_to_amount: input.toAmount ?? undefined,
        p_exchange_rate: input.exchangeRate ?? undefined,
        p_note: input.note ?? undefined,
        p_vehicle_id: undefined,
      })
      if (error) fail(error, "No se pudo registrar el movimiento.")
      await Promise.all([loadTransactions(), loadAccounts()])
    },
    [supabase, loadTransactions, loadAccounts]
  )

  const updateTransaction = useCallback(
    async (id: string, input: NewTransactionInput) => {
      const previa = transactions.find((t) => t.id === id)
      const { error } = await supabase.rpc("update_transaction", {
        p_id: id,
        p_type: input.type,
        p_amount: input.amount,
        p_account_id: input.accountId,
        p_category: input.category,
        p_occurred_at: input.date ?? previa?.date ?? new Date().toISOString(),
        p_to_account_id: input.toAccountId ?? undefined,
        p_to_amount: input.toAmount ?? undefined,
        p_exchange_rate: input.exchangeRate ?? undefined,
        p_note: input.note ?? undefined,
        p_vehicle_id: previa?.vehicleId ?? undefined,
      })
      if (error) fail(error, "No se pudo modificar el movimiento.")
      await Promise.all([loadTransactions(), loadAccounts()])
    },
    [supabase, transactions, loadTransactions, loadAccounts]
  )

  const deleteTransaction = useCallback(
    async (id: string) => {
      // Sin código de reversión: el saldo se deriva de los movimientos
      const { error } = await supabase.from("transactions").delete().eq("id", id)
      if (error) fail(error, "No se pudo eliminar el movimiento.")
      await Promise.all([loadTransactions(), loadAccounts()])
    },
    [supabase, loadTransactions, loadAccounts]
  )

  // ---------------------------------------------------------------------------
  // Categorías
  // ---------------------------------------------------------------------------

  const addCategory = useCallback(
    async (name: string, type: "income" | "expense", color: string) => {
      if (!uid) throw new Error("Usuario no autenticado.")
      const { error } = await supabase.from("categories").insert({ user_id: uid, name, type, color })
      if (error) fail(error, "No se pudo crear la categoría.")
      await loadCategories()
    },
    [supabase, uid, loadCategories]
  )

  const updateCategory = useCallback(
    async (id: string, name: string, color: string) => {
      const { error } = await supabase.from("categories").update({ name, color }).eq("id", id)
      if (error) fail(error, "No se pudo actualizar la categoría.")
      await loadCategories()
    },
    [supabase, loadCategories]
  )

  const setCategoryFixed = useCallback(
    async (id: string, isFixed: boolean) => {
      const { error } = await supabase.from("categories").update({ is_fixed: isFixed }).eq("id", id)
      if (error) fail(error, "No se pudo actualizar la categoría.")
      await loadCategories()
    },
    [supabase, loadCategories]
  )

  const deleteCategory = useCallback(
    async (id: string) => {
      const { error } = await supabase.from("categories").delete().eq("id", id)
      if (error) fail(error, "No se pudo eliminar la categoría.")
      await loadCategories()
    },
    [supabase, loadCategories]
  )

  // ---------------------------------------------------------------------------
  // Acciones
  // ---------------------------------------------------------------------------

  const fetchPrices = useCallback(async (symbols: string[]) => {
    if (symbols.length === 0) return
    try {
      const res = await fetch(`/api/stocks?symbols=${symbols.join(",")}`, { headers: await getApiAuthHeaders() })
      if (!res.ok) return
      const data = await res.json()
      setStockPrices((prev) => ({ ...prev, ...data }))
    } catch (err) {
      console.warn("Error fetching market prices:", err)
    }
  }, [])

  const symbolsKey = Array.from(
    new Set([...watchlist.map((w) => w.symbol), ...stockTransactions.map((t) => t.symbol)])
  ).sort().join(",")

  useEffect(() => {
    if (!symbolsKey) return
    let last = 0
    // Con la app en segundo plano nadie mira los precios; al volver se ponen al día.
    const refresh = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < PRICES_REFRESH_MS - 1000) return
      last = Date.now()
      void fetchPrices(symbolsKey.split(","))
    }
    refresh()
    const interval = setInterval(refresh, PRICES_REFRESH_MS)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      clearInterval(interval)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [symbolsKey, fetchPrices])

  const holdings = useMemo(() => {
    const map = new Map<string, { shares: number; totalCost: number }>()
    const sorted = [...stockTransactions].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())

    for (const tx of sorted) {
      const current = map.get(tx.symbol) || { shares: 0, totalCost: 0 }
      if (tx.type === "buy") {
        map.set(tx.symbol, {
          shares: current.shares + tx.shares,
          totalCost: current.totalCost + tx.shares * tx.price,
        })
      } else {
        const nextShares = Math.max(0, current.shares - tx.shares)
        map.set(tx.symbol, {
          shares: nextShares,
          totalCost: nextShares === 0 ? 0 : current.totalCost * (nextShares / current.shares),
        })
      }
    }

    const list: StockHolding[] = []
    map.forEach((value, symbol) => {
      // La base guarda 8 decimales; sumar en coma flotante agrega un resto.
      const shares = Number(value.shares.toFixed(8))
      if (shares <= 0) return
      const avgBuyPrice = Number((value.totalCost / shares).toFixed(2))
      const priceInfo = stockPrices[symbol]
      const currentPrice = priceInfo?.price ?? avgBuyPrice
      const currentValue = Number((shares * currentPrice).toFixed(2))
      const profitLoss = Number((currentValue - value.totalCost).toFixed(2))
      list.push({
        symbol,
        name: priceInfo?.name ?? symbol,
        shares,
        avgBuyPrice,
        totalCost: Number(value.totalCost.toFixed(2)),
        currentPrice,
        currentValue,
        profitLoss,
        profitLossPercent: value.totalCost > 0 ? Number(((profitLoss / value.totalCost) * 100).toFixed(2)) : 0,
      })
    })
    return list
  }, [stockTransactions, stockPrices])

  const portfolioTotalValue = useMemo(() => holdings.reduce((sum, h) => sum + h.currentValue, 0), [holdings])
  const portfolioTotalProfitLoss = useMemo(() => holdings.reduce((sum, h) => sum + h.profitLoss, 0), [holdings])
  const portfolioTotalProfitLossPercent = useMemo(() => {
    const totalCost = holdings.reduce((sum, h) => sum + h.totalCost, 0)
    return totalCost > 0 ? Number(((portfolioTotalProfitLoss / totalCost) * 100).toFixed(2)) : 0
  }, [holdings, portfolioTotalProfitLoss])

  const applyStockSplit = useCallback(
    async (symbol: string, ratio: number, effectiveOn: string) => {
      const { error } = await supabase.rpc("apply_stock_split", {
        p_symbol: symbol,
        p_ratio: ratio,
        p_effective_on: effectiveOn,
      })
      if (error) fail(error, "No se pudo aplicar la división.")
      await loadStockTrades()
    },
    [supabase, loadStockTrades]
  )

  const addWatchlistStock = useCallback(
    async (symbol: string) => {
      if (!uid) throw new Error("Usuario no autenticado.")
      const clean = symbol.trim().toUpperCase()
      if (!clean) return

      let name = `${clean} Corp.`
      try {
        const res = await fetch(`/api/stocks?symbols=${clean}`, { headers: await getApiAuthHeaders() })
        if (res.ok) {
          const data = await res.json()
          if (data[clean]) {
            name = data[clean].name
            setStockPrices((prev) => ({ ...prev, [clean]: data[clean] }))
          }
        }
      } catch {
        // el nombre es cosmético: si la cotización no responde, se guarda igual
      }

      const { error } = await supabase.from("watchlist").upsert({ user_id: uid, symbol: clean, name })
      if (error) fail(error, "No se pudo agregar el símbolo.")
      await loadWatchlist()
    },
    [supabase, uid, loadWatchlist]
  )

  const removeWatchlistStock = useCallback(
    async (symbol: string) => {
      const { error } = await supabase.from("watchlist").delete().eq("symbol", symbol.toUpperCase())
      if (error) fail(error, "No se pudo quitar el símbolo.")
      await loadWatchlist()
    },
    [supabase, loadWatchlist]
  )

  const executeStockTransaction = useCallback(
    async (input: { symbol: string; type: "buy" | "sell"; shares: number; price: number; date: string; accountId: string }) => {
      const { error } = await supabase.rpc("execute_stock_trade", {
        p_symbol: input.symbol,
        p_side: input.type,
        p_shares: input.shares,
        p_price: input.price,
        p_account_id: input.accountId,
        p_occurred_at: input.date,
      })
      if (error) fail(error, "No se pudo registrar la operación.")
      await Promise.all([loadStockTrades(), loadTransactions(), loadAccounts()])
    },
    [supabase, loadStockTrades, loadTransactions, loadAccounts]
  )

  // ---------------------------------------------------------------------------
  // Vehículos
  // ---------------------------------------------------------------------------

  const addVehicle = useCallback(
    async (input: Omit<Vehicle, "id" | "createdAt">) => {
      if (!uid) throw new Error("Usuario no autenticado.")
      const { error } = await supabase.from("vehicles").insert({
        user_id: uid,
        name: input.name,
        type: input.type,
        brand: input.brand ?? null,
        model: input.model ?? null,
        year: input.year ?? null,
        plate: input.plate ?? null,
        odometer: Math.round(input.odometer ?? 0),
        fuel_capacity: input.fuelCapacity ?? null,
      })
      if (error) fail(error, "No se pudo crear el vehículo.")
      await loadVehicles()
    },
    [supabase, uid, loadVehicles]
  )

  const updateVehicle = useCallback(
    async (id: string, input: Partial<Omit<Vehicle, "id" | "createdAt">>) => {
      const { error } = await supabase.from("vehicles").update(fromVehicle(input)).eq("id", id)
      if (error) fail(error, "No se pudo actualizar el vehículo.")
      await loadVehicles()
    },
    [supabase, loadVehicles]
  )

  const deleteVehicle = useCallback(
    async (id: string) => {
      const { error } = await supabase.rpc("delete_vehicle", { p_id: id })
      if (error) fail(error, "No se pudo eliminar el vehículo.")
      await Promise.all([loadVehicles(), loadVehicleLogs(), loadTransactions(), loadAccounts()])
    },
    [supabase, loadVehicles, loadVehicleLogs, loadTransactions, loadAccounts]
  )

  const addVehicleLog = useCallback(
    async (input: Omit<VehicleLog, "id" | "transactionId">) => {
      const { error } = await supabase.rpc("create_vehicle_log", {
        p_vehicle_id: input.vehicleId,
        p_type: input.type,
        p_occurred_at: input.date,
        p_odometer: Math.round(input.odometer ?? 0),
        p_amount: input.amount ?? 0,
        p_account_id: input.accountId ?? undefined,
        p_note: input.note ?? undefined,
        p_extra: vehicleLogExtras(input),
      })
      if (error) fail(error, "No se pudo registrar el gasto del vehículo.")
      await Promise.all([loadVehicleLogs(), loadVehicles(), loadTransactions(), loadAccounts()])
    },
    [supabase, loadVehicleLogs, loadVehicles, loadTransactions, loadAccounts]
  )

  const updateVehicleLog = useCallback(
    async (id: string, input: Omit<VehicleLog, "id">) => {
      // One database transaction: a failed edit retains the event and expense.
      const { error } = await supabase.rpc("update_vehicle_log", {
        p_id: id,
        p_vehicle_id: input.vehicleId,
        p_type: input.type,
        p_occurred_at: input.date,
        p_odometer: Math.round(input.odometer ?? 0),
        p_amount: input.amount ?? 0,
        p_account_id: input.accountId ?? undefined,
        p_note: input.note ?? undefined,
        p_extra: vehicleLogExtras(input),
      })
      if (error) fail(error, "No se pudo actualizar el registro.")
      await Promise.all([loadVehicleLogs(), loadVehicles(), loadTransactions(), loadAccounts()])
    },
    [supabase, loadVehicleLogs, loadVehicles, loadTransactions, loadAccounts]
  )

  const deleteVehicleLog = useCallback(
    async (id: string) => {
      const { error } = await supabase.rpc("delete_vehicle_log", { p_id: id })
      if (error) fail(error, "No se pudo eliminar el registro.")
      await Promise.all([loadVehicleLogs(), loadTransactions(), loadAccounts()])
    },
    [supabase, loadVehicleLogs, loadTransactions, loadAccounts]
  )

  // ---------------------------------------------------------------------------
  // Vencimientos
  // ---------------------------------------------------------------------------

  const addDueItem = useCallback(
    async (input: Omit<DueItem, "id" | "createdAt">) => {
      if (!uid) throw new Error("Usuario no autenticado.")
      const { error } = await supabase.from("due_items").insert({
        user_id: uid,
        title: input.title,
        category: input.category,
        amount: input.amount,
        currency: input.currency,
        due_date: input.dueDate,
        frequency: input.frequency,
        reminder_days_before: input.reminderDaysBefore,
        auto_renew: input.autoRenew,
        account_id: input.accountId || null,
        status: input.status || "pending",
      })
      if (error) fail(error, "No se pudo crear el vencimiento.")
      await loadDueItems()
    },
    [supabase, uid, loadDueItems]
  )

  const updateDueItem = useCallback(
    async (id: string, input: Partial<Omit<DueItem, "id">>) => {
      const { error } = await supabase
        .from("due_items")
        .update({ ...fromDueItem(input), updated_at: new Date().toISOString() })
        .eq("id", id)
      if (error) fail(error, "No se pudo actualizar el vencimiento.")
      await loadDueItems()
    },
    [supabase, loadDueItems]
  )

  const deleteDueItem = useCallback(
    async (id: string) => {
      const { error } = await supabase.from("due_items").delete().eq("id", id)
      if (error) fail(error, "No se pudo eliminar el vencimiento.")
      await loadDueItems()
    },
    [supabase, loadDueItems]
  )

  const markDueItemAsPaid = useCallback(
    async (id: string, registerTx?: { accountId: string; amount?: number; category?: string; note?: string }) => {
      const { error } = await supabase.rpc("pay_due_item", {
        p_id: id,
        p_account_id: registerTx?.accountId ?? undefined,
        p_amount: registerTx?.amount ?? undefined,
        p_category: registerTx?.category ?? undefined,
        p_note: registerTx?.note ?? undefined,
      })
      if (error) fail(error, "No se pudo registrar el pago.")
      await Promise.all([loadDueItems(), loadTransactions(), loadAccounts()])
    },
    [supabase, loadDueItems, loadTransactions, loadAccounts]
  )

  const markDueItemAsPending = useCallback(
    async (id: string) => {
      const { error } = await supabase
        .from("due_items")
        .update({ status: "pending", paid_at: null, updated_at: new Date().toISOString() })
        .eq("id", id)
      if (error) fail(error, "No se pudo actualizar el vencimiento.")
      await loadDueItems()
    },
    [supabase, loadDueItems]
  )

  // ---------------------------------------------------------------------------
  // Preferencias y notificaciones
  // ---------------------------------------------------------------------------

  // La fila de user_settings se arma siempre entera a partir de los refs.
  // Si todavía no existe, el upsert la inserta completa en vez de dejar que las
  // columnas que no mandamos caigan en el default y pisen lo que hay en memoria.
  const persistSettings = useCallback(async () => {
    if (!uidRef.current) return
    const macro = macroSettingsRef.current
    settingsWritesRef.current += 1
    const { error } = await supabase.from("user_settings").upsert({
      user_id: uidRef.current,
      exchange_rate: macro.exchangeRate,
      annual_inflation: macro.annualInflation,
      annual_devaluation: macro.annualDevaluation,
      annual_return: macro.annualReturn,
      rates: macro.rates ?? null,
      updated_at: macro.lastUpdated || new Date().toISOString(),
      ...fromProjectionSettings(projectionSettingsRef.current),
      ...fromDefaultAccounts(defaultAccountsRef.current),
    })
    settingsWritesRef.current -= 1
    if (error) console.error("No se pudieron guardar las preferencias:", error.message)
  }, [supabase])

  // Arrastrar un slider dispara un onChange por paso. Sin esto, mover la
  // inflación de 45 a 120 eran ~75 upserts.
  const flushSettings = useCallback(() => {
    if (persistTimerRef.current === null) return
    clearTimeout(persistTimerRef.current)
    persistTimerRef.current = null
    void persistSettings()
  }, [persistSettings])

  const schedulePersistSettings = useCallback(() => {
    settingsEditsRef.current += 1
    if (persistTimerRef.current !== null) clearTimeout(persistTimerRef.current)
    persistTimerRef.current = setTimeout(() => {
      persistTimerRef.current = null
      void persistSettings()
    }, SETTINGS_PERSIST_DELAY_MS)
  }, [persistSettings])

  // Que cerrar la pestaña o mandar la PWA al fondo no se coma el último cambio.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") flushSettings()
    }
    document.addEventListener("visibilitychange", onHide)
    window.addEventListener("pagehide", flushSettings)
    return () => {
      document.removeEventListener("visibilitychange", onHide)
      window.removeEventListener("pagehide", flushSettings)
      flushSettings()
    }
  }, [flushSettings])

  const updateMacroSettings = useCallback(
    async (settings: Partial<MacroSettings>) => {
      applyMacroSettings({
        ...macroSettingsRef.current,
        ...settings,
        // Es la fecha de la cotización: mover la inflación no la renueva.
        ...("exchangeRate" in settings ? { lastUpdated: new Date().toISOString() } : {}),
      })
      schedulePersistSettings()
    },
    [applyMacroSettings, schedulePersistSettings]
  )

  const updateProjectionSettings = useCallback(
    (settings: Partial<ProjectionSettings>) => {
      applyProjectionSettings({ ...projectionSettingsRef.current, ...settings })
      schedulePersistSettings()
    },
    [applyProjectionSettings, schedulePersistSettings]
  )

  // Una elección puntual, no un slider: se guarda sin esperar al debounce.
  const setDefaultAccount = useCallback(
    (currency: Currency, accountId: string | null) => {
      applyDefaultAccounts({ ...defaultAccountsRef.current, [currency]: accountId })
      settingsEditsRef.current += 1
      if (persistTimerRef.current !== null) clearTimeout(persistTimerRef.current)
      persistTimerRef.current = null
      void persistSettings()
    },
    [applyDefaultAccounts, persistSettings]
  )

  // Trae del mercado sólo lo que es un dato observado: la cotización del dólar.
  // La inflación, la devaluación y el retorno son supuestos de planificación que
  // elige el usuario; /api/macro los devuelve nada más que como sugerencia, y
  // escribirlos acá le borraba su configuración cada vez que entraba a
  // Proyecciones (la página sincronizaba sola al montar).
  const syncMacroFromApi = useCallback(async (): Promise<MacroSettings> => {
    try {
      const res = await fetch("/api/macro", { headers: await getApiAuthHeaders() })
      if (res.ok) {
        const data = await res.json()
        const next: Partial<MacroSettings> = {}

        const rate = Number(data.recommendedExchangeRate)
        if (Number.isFinite(rate) && rate > 0 && data.rates) {
          next.exchangeRate = rate
          next.rates = data.rates
          await updateMacroSettings(next)
        }
      }
    } catch (err) {
      console.error("Error syncing macro data from API:", err)
    }
    return macroSettingsRef.current
  }, [updateMacroSettings])

  // La cotización se renueva sola al abrir la app y al volver a ella. Espera a
  // las preferencias del servidor: guardar escribe la fila entera, y hacerlo
  // con la copia del dispositivo pisaría lo que cambiaste en otro.
  const lastFxAttemptRef = useRef(0)
  useEffect(() => {
    if (!uid || !settingsFresh) return
    const refresh = () => {
      if (document.visibilityState !== "visible") return
      if (!fxIsStale(macroSettingsRef.current.lastUpdated)) return
      // Si la fuente está caída, no insistir cada vez que se cambia de pestaña.
      if (Date.now() - lastFxAttemptRef.current < 60_000) return
      lastFxAttemptRef.current = Date.now()
      void syncMacroFromApi()
    }
    refresh()
    document.addEventListener("visibilitychange", refresh)
    return () => document.removeEventListener("visibilitychange", refresh)
  }, [uid, settingsFresh, syncMacroFromApi])

  // ---------------------------------------------------------------------------
  // Metas del planificador
  // ---------------------------------------------------------------------------

  const addGoal = useCallback(
    async (input: Omit<Goal, "id" | "priority">) => {
      if (!uid) throw new Error("Usuario no autenticado.")
      // Al final de la cascada: la meta nueva se persigue después de las que ya
      // están cargadas.
      const nextPriority = goals.reduce((max, g) => Math.max(max, g.priority), 0) + 1
      const { error } = await supabase.from("goals").insert({
        user_id: uid,
        name: input.name,
        amount: input.amount,
        currency: input.currency,
        kind: input.kind,
        priority: nextPriority,
        paid_amount: input.paidAmount ?? 0,
      })
      if (error) fail(error, "No se pudo crear la meta.")
      await loadGoals()
    },
    [supabase, uid, goals, loadGoals]
  )

  const updateGoal = useCallback(
    async (id: string, changes: Partial<Goal>) => {
      const { error } = await supabase
        .from("goals")
        .update({ ...fromGoal(changes), updated_at: new Date().toISOString() })
        .eq("id", id)
      if (error) fail(error, "No se pudo actualizar la meta.")
      await loadGoals()
    },
    [supabase, loadGoals]
  )

  const deleteGoal = useCallback(
    async (id: string) => {
      const { error } = await supabase.from("goals").delete().eq("id", id)
      if (error) fail(error, "No se pudo eliminar la meta.")
      await loadGoals()
    },
    [supabase, loadGoals]
  )

  /** Reescribe las prioridades para que queden densas y en el orden recibido. */
  const reorderGoals = useCallback(
    async (orderedIds: string[]) => {
      const byId = new Map(goals.map((g) => [g.id, g]))
      const changed = orderedIds
        .map((id, index) => ({ goal: byId.get(id), priority: index + 1 }))
        .filter((entry): entry is { goal: Goal; priority: number } =>
          Boolean(entry.goal) && entry.goal!.priority !== entry.priority
        )
      if (changed.length === 0) return

      // Pintamos el orden nuevo antes de ir a la red: reordenar tiene que
      // sentirse instantáneo aunque la escritura tarde.
      setGoals(orderedIds.map((id, index) => ({ ...byId.get(id)!, priority: index + 1 })))

      const updatedAt = new Date().toISOString()
      const results = await Promise.all(
        changed.map(({ goal, priority }) =>
          supabase.from("goals").update({ priority, updated_at: updatedAt }).eq("id", goal.id)
        )
      )
      const failed = results.find((r) => r.error)
      if (failed?.error) {
        await loadGoals()
        fail(failed.error, "No se pudo reordenar las metas.")
      }
    },
    [supabase, goals, loadGoals]
  )

  const totalsByCurrency = useMemo(
    () =>
      accounts.reduce(
        (acc, a) => {
          acc[a.currency] = (acc[a.currency] ?? 0) + Number(a.balance)
          return acc
        },
        { ARS: 0, USD: 0 } as Record<Currency, number>
      ),
    [accounts]
  )

  // La FK limpia la fila cuando se borra la cuenta, pero hasta que llega el
  // realtime de user_settings el id viejo seguiría circulando.
  const defaultAccounts = useMemo<DefaultAccounts>(() => {
    const valid = (currency: Currency) => {
      const id = storedDefaultAccounts[currency]
      return accounts.some((a) => a.id === id && a.currency === currency) ? id : null
    }
    return { ARS: valid("ARS"), USD: valid("USD") }
  }, [storedDefaultAccounts, accounts])

  const value: FinanceContextValue = useMemo(
    () => ({
      user,
      loading,
      login,
      logout,
      sendPasswordResetLink,
      changePassword,
      sendEmailVerificationLink,
      reloadUser,
      updateProfile,
      accounts,
      transactions,
      categories,
      addTransaction,
      updateTransaction,
      deleteTransaction,
      addAccount,
      updateAccount,
      deleteAccount,
      addCategory,
      updateCategory,
      deleteCategory,
      setCategoryFixed,
      applyStockSplit,
      getAccount,
      totalsByCurrency,
      watchlist,
      stockTransactions,
      stockPrices,
      holdings,
      portfolioTotalValue,
      portfolioTotalProfitLoss,
      portfolioTotalProfitLossPercent,
      addWatchlistStock,
      removeWatchlistStock,
      executeStockTransaction,
      vehicles,
      vehicleLogs,
      addVehicle,
      updateVehicle,
      deleteVehicle,
      addVehicleLog,
      updateVehicleLog,
      deleteVehicleLog,
      dueItems,
      addDueItem,
      updateDueItem,
      deleteDueItem,
      markDueItemAsPaid,
      markDueItemAsPending,
      macroSettings,
      settingsLoaded,
      dataLoaded,
      syncFailed,
      retrySync,
      updateMacroSettings,
      syncMacroFromApi,
      projectionSettings,
      updateProjectionSettings,
      defaultAccounts,
      setDefaultAccount,
      goals,
      addGoal,
      updateGoal,
      deleteGoal,
      reorderGoals,
    }),
    [
      user,
      loading,
      login,
      logout,
      sendPasswordResetLink,
      changePassword,
      sendEmailVerificationLink,
      reloadUser,
      updateProfile,
      accounts,
      transactions,
      categories,
      addTransaction,
      updateTransaction,
      deleteTransaction,
      addAccount,
      updateAccount,
      deleteAccount,
      addCategory,
      updateCategory,
      deleteCategory,
      setCategoryFixed,
      applyStockSplit,
      getAccount,
      totalsByCurrency,
      watchlist,
      stockTransactions,
      stockPrices,
      holdings,
      portfolioTotalValue,
      portfolioTotalProfitLoss,
      portfolioTotalProfitLossPercent,
      addWatchlistStock,
      removeWatchlistStock,
      executeStockTransaction,
      vehicles,
      vehicleLogs,
      addVehicle,
      updateVehicle,
      deleteVehicle,
      addVehicleLog,
      updateVehicleLog,
      deleteVehicleLog,
      dueItems,
      addDueItem,
      updateDueItem,
      deleteDueItem,
      markDueItemAsPaid,
      markDueItemAsPending,
      macroSettings,
      settingsLoaded,
      dataLoaded,
      syncFailed,
      retrySync,
      updateMacroSettings,
      syncMacroFromApi,
      projectionSettings,
      updateProjectionSettings,
      defaultAccounts,
      setDefaultAccount,
      goals,
      addGoal,
      updateGoal,
      deleteGoal,
      reorderGoals,
    ]
  )

  return <FinanceContext.Provider value={value}>{children}</FinanceContext.Provider>
}

export function useFinance() {
  const ctx = useContext(FinanceContext)
  if (!ctx) throw new Error("useFinance must be used within FinanceProvider")
  return ctx
}
