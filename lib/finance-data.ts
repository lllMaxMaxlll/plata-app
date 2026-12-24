// ---------------------------------------------------------------------------
// Domain types — kept framework-agnostic so they map cleanly to the Supabase rows
// ---------------------------------------------------------------------------

export type Currency = "ARS" | "USD"

export type TransactionType = "income" | "expense" | "transfer"

export interface Account {
  id: string
  name: string
  currency: Currency
  balance: number
  /** key used to pick an accent color / icon */
  kind: "bank" | "wallet" | "cash" | "crypto" | "savings"
}

export interface Transaction {
  id: string
  type: TransactionType
  amount: number
  /** primary account: source for expense/transfer, destination for income */
  accountId: string
  /** currency of amount at the time of the transaction; preserved if an account is later deleted */
  currency?: Currency
  /** destination account for transfers */
  toAccountId?: string
  /** amount credited to destination (transfers across currencies) */
  toAmount?: number
  exchangeRate?: number
  category: string
  note?: string
  date: string // ISO string
  vehicleId?: string
}

export interface Category {
  id: string
  name: string
  type: "income" | "expense"
  color: string
  /** Se paga igual todos los meses: alquiler, servicios. */
  isFixed?: boolean
}

export const DEFAULT_COLORS = [
  "oklch(0.76 0.16 156)", // Emerald
  "oklch(0.7 0.13 230)",  // Blue
  "oklch(0.78 0.15 75)",   // Yellow/Gold
  "oklch(0.66 0.18 350)",  // Orange/Rose
  "oklch(0.64 0.21 22)",   // Red
  "oklch(0.65 0.2 290)",   // Purple
  "oklch(0.7 0.18 330)",   // Pink
  "oklch(0.75 0.14 190)",  // Teal
]

export const INCOME_CATEGORIES = ["Salario", "Efectivo", "Inversiones", "Trabajo Extra"]
export const EXPENSE_CATEGORIES = ["Comida", "Servicios", "Transporte", "Alquiler", "Otros"]


// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Deleting an account keeps its movements, so they need something to show. */
export function accountLabel(account?: Pick<Account, "name">): string {
  return account?.name ?? "Cuenta eliminada"
}

/**
 * Currency a movement was made in. The value stored on the transaction wins: it is
 * written at creation time and survives the account being deleted, so reports keep
 * showing dollars as dollars. The account is only the fallback for documents
 * written before that field existed; `undefined` means neither source knows.
 */
export function transactionCurrency(
  transaction: Pick<Transaction, "currency" | "accountId">,
  account?: Pick<Account, "currency">
): Currency | undefined {
  return transaction.currency ?? account?.currency
}

export function formatCurrency(amount: number, currency: Currency): string {
  const symbol = "$"
  const formatted = new Intl.NumberFormat("es-AR", {
    minimumFractionDigits: currency === "USD" ? 2 : 0,
    maximumFractionDigits: currency === "USD" ? 2 : 0,
  }).format(Math.abs(amount))
  return `${amount < 0 ? "-" : ""}${currency} ${symbol}${formatted}`
}

export function formatShort(amount: number, currency: Currency): string {
  const symbol = currency === "USD" ? "US$" : "$"
  const formatted = new Intl.NumberFormat("es-AR", {
    minimumFractionDigits: currency === "USD" ? 2 : 0,
    maximumFractionDigits: currency === "USD" ? 2 : 0,
  }).format(Math.abs(amount))
  return `${amount < 0 ? "-" : ""}${symbol}${formatted}`
}

/**
 * Formato abreviado para ejes y etiquetas apretadas: 1,2 M, 153 M, 4,5 k.
 *
 * formatShort, pese al nombre, escribe el número entero: en el eje del gráfico
 * de proyecciones las etiquetas en pesos quedaban como "$153.044.309" dentro de
 * 57 px y se pisaban entre sí.
 */
export function formatCompact(amount: number, currency: Currency): string {
  const symbol = currency === "USD" ? "US$" : "$"
  const abs = Math.abs(amount)
  const sign = amount < 0 ? "-" : ""

  const units: [number, string][] = [
    [1e12, " B"],
    [1e9, " MM"],
    [1e6, " M"],
    [1e3, " k"],
  ]

  for (const [size, suffix] of units) {
    if (abs >= size) {
      const value = abs / size
      // Una cifra decimal sólo mientras aporte algo: 1,2 M sí, 153,0 M no.
      const digits = value < 10 ? 1 : 0
      return `${sign}${symbol}${value.toLocaleString("es-AR", {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      })}${suffix}`
    }
  }

  return `${sign}${symbol}${abs.toLocaleString("es-AR", {
    maximumFractionDigits: abs < 100 && currency === "USD" ? 2 : 0,
  })}`
}

export const CATEGORY_COLORS: Record<string, string> = {
  Comida: "var(--chart-1)",
  Servicios: "var(--chart-2)",
  Transporte: "var(--chart-3)",
  Alquiler: "var(--chart-4)",
  Otros: "var(--chart-5)",
}

// ---------------------------------------------------------------------------
// Stocks and Investments Data Types
// ---------------------------------------------------------------------------

export interface WatchlistStock {
  id: string // matches symbol
  symbol: string
  name: string
  addedAt: string
}

export interface StockTransaction {
  id: string
  symbol: string
  type: "buy" | "sell"
  shares: number
  price: number // USD per share
  date: string // ISO string
  accountId: string // linked USD account ID
}

export interface StockHolding {
  symbol: string
  name: string
  shares: number
  avgBuyPrice: number
  totalCost: number
  currentPrice: number
  currentValue: number
  profitLoss: number
  profitLossPercent: number
}

// ---------------------------------------------------------------------------
// Vehicles and Vehicle Expenses Data Types
// ---------------------------------------------------------------------------

export type VehicleType = "motorcycle" | "car" | "truck" | "other"

export interface Vehicle {
  id: string
  name: string
  type: VehicleType
  brand?: string
  model?: string
  year?: number
  plate?: string
  odometer: number // Current odometer reading in km
  fuelCapacity?: number // Tank size in liters (optional)
  createdAt: string
}

export type VehicleLogType = "fuel" | "service" | "part" | "gear" | "insurance" | "other"

export interface VehicleLog {
  id: string
  vehicleId: string
  type: VehicleLogType
  date: string // ISO string
  odometer: number // Km reading at the time of log
  amount: number // Cost
  note?: string

  // Optional link to general transaction/account
  accountId?: string
  transactionId?: string

  // Fuel specific
  liters?: number
  gasStation?: string
  pricePerLiter?: number
  isFullTank?: boolean

  // Service specific
  serviceType?: string
  provider?: string
  nextServiceOdometer?: number
  nextServiceDate?: string

  // Gear / Parts / Other specific
  itemName?: string
}

// ---------------------------------------------------------------------------
// Due Dates and Recurring Services Data Types
// ---------------------------------------------------------------------------

export type GoalKind = "reserve" | "purchase"

/**
 * Meta del planificador de proyecciones. `reserve` inmoviliza capital (un fondo
 * de emergencia que no se gasta); `purchase` lo descuenta del patrimonio.
 * Se resuelven en cascada, por `priority` ascendente.
 */
export interface Goal {
  id: string
  name: string
  amount: number
  currency: Currency
  kind: GoalKind
  priority: number
  /** Lo que ya se pagó: la meta pide sólo lo que falta. */
  paidAmount?: number
  achievedAt?: string | null
  createdAt?: string
  updatedAt?: string
}

/** Lo que falta juntar para una meta. */
export function goalRemaining(goal: Pick<Goal, "amount" | "paidAmount">): number {
  return Math.max(0, goal.amount - (goal.paidAmount ?? 0))
}

export type DueFrequency = "monthly" | "yearly" | "biweekly" | "one_time"
export type DueItemStatus = "pending" | "paid"

export interface DueItem {
  id: string
  title: string
  category: string
  amount: number
  currency: Currency
  dueDate: string // YYYY-MM-DD
  frequency: DueFrequency
  reminderDaysBefore: number // 1, 2, 3, 5, 7, 10 days before
  status: DueItemStatus
  autoRenew: boolean
  accountId?: string // Default account for payment
  paidAt?: string | null
  createdAt: string
  updatedAt?: string
}

export const DUE_CATEGORIES = [
  "Servicios",
  "Alquiler",
  "Tarjeta de Crédito",
  "Impuestos",
  "Subscripciones",
  "Seguros",
  "Educación",
  "Otros",
]
