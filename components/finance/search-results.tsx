"use client"

import { CalendarRange, Info, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { formatShort, type Currency, type Transaction } from "@/lib/finance-data"
import { cn } from "@/lib/utils"
import { TransactionList } from "./transaction-list"
import { useUI } from "./ui-context"
import type { SearchResult, UnavailableReason } from "./use-semantic-search"

/** La respuesta a una pregunta: la suma real y los movimientos que la forman. */
export function SearchResults({
  result,
  onEditTransaction,
}: {
  result: SearchResult
  onEditTransaction?: (tx: Transaction) => void
}) {
  const { mask } = useUI()
  const totals = Object.entries(result.totals)
  const count = result.transactions.length

  return (
    <section className="space-y-4">
      <div className="rounded-2xl border-2 border-border bg-sky p-4 text-ink shadow-sm">
        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] font-semibold">
          <span>
            {count} {count === 1 ? "movimiento" : "movimientos"}
          </span>
          {result.dateRange && (
            <span className="inline-flex items-center gap-1 rounded-full border-[1.5px] border-ink bg-white/70 px-2 py-0.5">
              <CalendarRange className="size-3" />
              {result.dateRange.label}
            </span>
          )}
        </div>
        <div className="mt-1 flex flex-wrap gap-x-5">
          {(totals.length > 0 ? totals : [["ARS", 0] as [string, number]]).map(([currency, total]) => (
            <p key={currency} className="text-3xl font-extrabold tracking-tighter">
              {mask(formatShort(total, currency as Currency))}
            </p>
          ))}
        </div>
      </div>

      {count === 0 ? (
        <p className="rounded-2xl border-2 border-dashed border-border py-8 text-center text-sm text-muted-foreground">
          No encontré movimientos que coincidan.
          {result.dateRange && ` El filtro de fecha fue: ${result.dateRange.label}.`}
        </p>
      ) : (
        <div className="rounded-2xl border-2 border-border bg-card px-3.5 py-1">
          <TransactionList transactions={result.transactions} onEditTransaction={onEditTransaction} />
        </div>
      )}
    </section>
  )
}

const UNAVAILABLE_COPY: Record<UnavailableReason, string> = {
  // Es lo esperable corriendo en local sin credenciales de Cloudflare.
  "no-binding":
    "La búsqueda semántica no está configurada en este entorno. El filtro por fecha sigue funcionando.",
  "embedding-failed":
    "No se pudo procesar la consulta (el modelo no respondió). Probá de nuevo en un momento.",
  "index-error":
    "El índice de búsqueda no respondió. Probá de nuevo; si sigue igual, mirá los logs del Worker.",
}

/** Estado del índice. Sólo ocupa lugar cuando hay algo que decir. */
export function IndexStatus({
  available,
  reason,
  pending,
  syncing,
  onSync,
}: {
  available: boolean
  reason: UnavailableReason | null
  pending: number
  syncing: boolean
  onSync: () => void
}) {
  if (!available) {
    return (
      <p className="flex items-start gap-2 rounded-2xl border-2 border-dashed border-border p-3 text-xs text-muted-foreground">
        <Info className="mt-0.5 size-3.5 shrink-0" />
        <span>{UNAVAILABLE_COPY[reason ?? "no-binding"]}</span>
      </p>
    )
  }

  if (pending === 0 && !syncing) return null

  return (
    <div className="flex items-center justify-between gap-3 rounded-2xl border-2 border-border bg-card p-3">
      <p className="text-xs text-muted-foreground">
        {syncing ? "Indexando movimientos…" : `${pending} ${pending === 1 ? "movimiento" : "movimientos"} sin indexar.`}
      </p>
      <Button type="button" size="sm" variant="outline" disabled={syncing} onClick={onSync} className="h-8 gap-1.5 text-xs">
        <RefreshCw className={cn("size-3.5", syncing && "animate-spin")} />
        {syncing ? "Indexando" : "Indexar ahora"}
      </Button>
    </div>
  )
}
