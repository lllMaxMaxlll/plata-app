"use client"

import { useState } from "react"
import { format } from "date-fns"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog"
import { useFinance } from "./finance-provider"

/** Registra una división: multiplica las acciones compradas antes y achica su precio en la misma proporción. */
export function StockSplitDialog({ symbol, onClose }: { symbol: string | null; onClose: () => void }) {
  return (
    <ResponsiveDialog open={symbol !== null} onOpenChange={(open) => !open && onClose()}>
      <ResponsiveDialogContent className="sm:max-w-[420px]">
        {symbol && <SplitForm key={symbol} symbol={symbol} onClose={onClose} />}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

function SplitForm({ symbol, onClose }: { symbol: string; onClose: () => void }) {
  const { applyStockSplit, holdings } = useFinance()
  const [now, setNow] = useState("")
  const [before, setBefore] = useState("1")
  const [day, setDay] = useState(() => format(new Date(), "yyyy-MM-dd"))
  const [saving, setSaving] = useState(false)

  const ratio = Number(now) / Number(before)
  const valid = Number.isFinite(ratio) && ratio > 0 && ratio !== 1 && ratio <= 1000 && day !== ""
  const shares = holdings.find((h) => h.symbol === symbol)?.shares

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!valid || saving) return
    setSaving(true)
    try {
      await applyStockSplit(symbol, ratio, day)
      toast.success(`División de ${symbol} aplicada.`)
      onClose()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "No se pudo aplicar la división.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <ResponsiveDialogHeader>
        <ResponsiveDialogTitle>División de {symbol}</ResponsiveDialogTitle>
        <ResponsiveDialogDescription>
          Corrige lo que compraste antes de esa fecha. Lo que pagaste y tu saldo no cambian. No se puede deshacer desde acá.
        </ResponsiveDialogDescription>
      </ResponsiveDialogHeader>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="split-now">Acciones nuevas</Label>
          <Input id="split-now" type="number" min="0" step="any" inputMode="decimal" placeholder="8" value={now} onChange={(e) => setNow(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="split-before">por cada</Label>
          <Input id="split-before" type="number" min="0" step="any" inputMode="decimal" value={before} onChange={(e) => setBefore(e.target.value)} />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="split-day">Primer día con el precio nuevo</Label>
        <Input id="split-day" type="date" value={day} max={format(new Date(), "yyyy-MM-dd")} onChange={(e) => setDay(e.target.value)} />
      </div>
      {shares !== undefined && (
        <p className="text-xs text-muted-foreground">
          Hoy la app te muestra {shares.toLocaleString("es-AR", { maximumFractionDigits: 8 })} acciones. Después, comparalo con tu broker.
        </p>
      )}
      <Button type="submit" className="w-full" disabled={!valid || saving}>
        {saving ? "Aplicando…" : "Aplicar división"}
      </Button>
    </form>
  )
}
