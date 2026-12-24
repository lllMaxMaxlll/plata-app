"use client"

import { useMemo, useState } from "react"
import { useFinance } from "./finance-provider"
import { PageHeader } from "./page-header"
import { useConfirm } from "./confirm-dialog"
import { GoalModal, type GoalDraft } from "./goal-modal"
import { runSimulation } from "@/lib/simulation-engine"
import { estimateMonthlySavings, sumOverdueLiabilities } from "@/lib/savings-capacity"
import {
  Target,
  ArrowUp,
  ArrowDown,
  Pencil,
  Trash2,
  ShieldCheck,
  ShoppingBag,
  Plus,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { formatShort, goalRemaining, type Goal } from "@/lib/finance-data"
import { pageClass } from "./lucas-ui"
import { cn } from "@/lib/utils"

const HORIZON_MONTHS = 60

/** Un porcentaje anual escrito a mano, dentro de lo que la base acepta. */
const percent = (value: string) => Math.min(500, Math.max(0, Number(value) || 0))

function NumberField({
  label,
  value,
  placeholder,
  onChange,
}: {
  label: string
  value: string
  placeholder?: string
  onChange: (value: string) => void
}) {
  return (
    <label className="block space-y-1">
      <span className="font-mono text-[10px] font-semibold uppercase text-muted-foreground">{label}</span>
      <Input
        type="number"
        inputMode="decimal"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="h-10 font-mono text-sm"
      />
    </label>
  )
}

export function ProjectionsView() {
  const {
    totalsByCurrency,
    loading,
    dataLoaded,
    accounts,
    transactions,
    dueItems,
    macroSettings,
    settingsLoaded,
    updateMacroSettings,
    projectionSettings,
    updateProjectionSettings,
    goals,
    addGoal,
    updateGoal,
    deleteGoal,
    reorderGoals,
  } = useFinance()
  const confirm = useConfirm()

  // Saldos reales de las cuentas. Las acciones quedan afuera: no son plata con
  // la que se pueda pagar una meta sin vender antes.
  const realARSBalance = totalsByCurrency.ARS || 0
  const realLiquidUSD = totalsByCurrency.USD || 0

  // Lo que ya se debe sale del patrimonio: sin esto, "patrimonio neto" no era
  // neto. Los vencimientos futuros no se restan porque ya los absorbe el ahorro
  // mensual, y contarlos acá sería contarlos dos veces.
  const overdue = useMemo(() => sumOverdueLiabilities(dueItems), [dueItems])
  const netARSBalance = Math.max(0, realARSBalance - overdue.ARS)
  const netLiquidUSD = Math.max(0, realLiquidUSD - overdue.USD)

  // El ahorro sale siempre de los movimientos. "Probar con" es para jugar con
  // otro número sin guardar nada: vacío vuelve al real.
  const savingsEstimate = useMemo(
    () => estimateMonthlySavings(transactions, accounts),
    [transactions, accounts]
  )
  const [tryARS, setTryARS] = useState("")
  const [tryUSD, setTryUSD] = useState("")
  const monthlySavingsARS = tryARS.trim() === "" ? savingsEstimate.ARS : Number(tryARS) || 0
  const monthlySavingsUSD = tryUSD.trim() === "" ? savingsEstimate.USD : Number(tryUSD) || 0

  const { annualReturnARS, annualReturnUSD } = projectionSettings
  const { annualInflation, annualDevaluation, exchangeRate } = macroSettings

  const [editingGoal, setEditingGoal] = useState<Goal | null>(null)
  const [isGoalModalOpen, setIsGoalModalOpen] = useState<boolean>(false)

  const simulationResult = useMemo(
    () =>
      runSimulation({
        initialNetWorth: { ARS: netARSBalance, USD: netLiquidUSD },
        monthlySavings: { ARS: monthlySavingsARS, USD: monthlySavingsUSD },
        annualInflationRate: annualInflation,
        annualDevaluationRate: annualDevaluation,
        annualReturnARS,
        annualReturnUSD,
        horizonMonths: HORIZON_MONTHS,
        displayCurrency: "ARS",
        initialExchangeRate: exchangeRate,
        // Sólo lo que falta: una meta ya pagada no retrasa a las que siguen.
        sequentialGoals: goals
          .filter((g) => goalRemaining(g) > 0)
          .map((g) => ({ ...g, amount: goalRemaining(g) })),
      }),
    [
      netARSBalance,
      netLiquidUSD,
      monthlySavingsARS,
      monthlySavingsUSD,
      annualInflation,
      annualDevaluation,
      annualReturnARS,
      annualReturnUSD,
      exchangeRate,
      goals,
    ]
  )

  const handleOpenAddGoal = () => {
    setEditingGoal(null)
    setIsGoalModalOpen(true)
  }

  const handleOpenEditGoal = (g: Goal) => {
    setEditingGoal(g)
    setIsGoalModalOpen(true)
  }

  const handleSaveGoal = async (draft: GoalDraft) => {
    if (editingGoal) await updateGoal(editingGoal.id, draft)
    else await addGoal(draft)
  }

  const handleRemoveGoal = async (goal: { id: string; name: string }) => {
    const confirmed = await confirm({ title: `¿Eliminar la meta "${goal.name}"?` })
    if (!confirmed) return false
    await deleteGoal(goal.id)
    return true
  }

  const handleMovePriority = (index: number, direction: "up" | "down") => {
    const targetIndex = direction === "up" ? index - 1 : index + 1
    if (targetIndex < 0 || targetIndex >= goals.length) return

    const orderedIds = goals.map((g) => g.id)
    const temp = orderedIds[index]
    orderedIds[index] = orderedIds[targetIndex]
    orderedIds[targetIndex] = temp

    void reorderGoals(orderedIds)
  }

  // Sin esto, el primer render simulaba con las cuentas todavía vacías: se veía
  // un patrimonio de $0 y un gráfico plano que un instante después pegaba un
  // salto.
  if (loading || !settingsLoaded || !dataLoaded) {
    return (
      <div
        className={cn(pageClass, "space-y-6")}
        aria-busy="true"
        aria-live="polite"
      >
        <span className="sr-only">Cargando tu proyección…</span>
        <Skeleton className="h-16 rounded-xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-24 rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-40 rounded-xl" />
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <Skeleton className="lg:col-span-7 xl:col-span-8 h-80 rounded-xl" />
          <Skeleton className="lg:col-span-5 xl:col-span-4 h-80 rounded-xl" />
        </div>
      </div>
    )
  }

  return (
    <div className={cn(pageClass, "space-y-6")}>
      {/* Header Banner */}
      <PageHeader
        route="projections"
        description="Cuándo llegás a cada meta con lo que ahorrás hoy."
        actions={
          <Button onClick={handleOpenAddGoal}>
            <Plus className="size-4" />
            Nueva meta
          </Button>
        }
      />

      {/* Metas en orden: se cumplen una detrás de otra */}
      <section>
        <div className="mb-3">
          <h2 className="text-base font-extrabold tracking-tight">Tus metas, en orden</h2>
          <p className="text-xs text-muted-foreground">
            Se cumplen una detrás de otra: cuando llegás a una, el ahorro pasa a la siguiente.
          </p>
        </div>

        {goals.length === 0 ? (
          <button
            type="button"
            onClick={handleOpenAddGoal}
            className="flex w-full cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-border px-4 py-8 text-center transition-colors hover:bg-grape/25"
          >
            <Target className="size-6" />
            <span className="font-bold">Poné tu primera meta</span>
            <span className="text-xs text-muted-foreground">Un viaje, un auto, un fondo de emergencia. Te digo cuándo llegás.</span>
          </button>
        ) : (
          <ol className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {goals.map((goal, idx) => {
              const res = simulationResult.sequentialGoalResults.find((r) => r.goal.id === goal.id)
              const paid = Math.min(1, (goal.paidAmount ?? 0) / goal.amount)
              // Lo pagado ya está; lo ahorrado cubre una parte de lo que falta.
              const coveragePercent = Math.round((paid + (1 - paid) * ((res?.coveragePercent ?? 0) / 100)) * 100)
              const isAchievedInHorizon = res?.isAchievedInHorizon ?? true
              const costInDisplayCurrency = res?.costInDisplayCurrency ?? 0
              return (
                <li
                  key={goal.id}
                  className={cn(
                    "flex flex-col rounded-2xl border-2 p-4",
                    isAchievedInHorizon ? "border-border bg-card" : "border-dashed border-border bg-transparent"
                  )}
                >
                  <div className="flex items-start gap-3">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-full border-2 border-border bg-lime font-mono text-sm font-bold text-ink">
                      {idx + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-extrabold">{goal.name}</p>
                      <span className="mt-0.5 inline-flex items-center gap-1 rounded-full border-[1.5px] border-border px-1.5 py-0.5 font-mono text-[10px] font-semibold">
                        {goal.kind === "reserve" ? <ShieldCheck className="size-3" /> : <ShoppingBag className="size-3" />}
                        {goal.kind === "reserve" ? "reserva" : "compra"}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-sm font-semibold">{formatShort(goal.amount, goal.currency)}</span>
                  </div>

                  <p className="mt-4 text-xs text-muted-foreground">{!res ? "Ya la pagaste" : isAchievedInHorizon ? "Llegás en" : "En cinco años no llegás"}</p>
                  <p className="text-lg font-extrabold tracking-tight">{res?.estimatedDateLabel ?? "Lista 🙌"}</p>
                  {res && isAchievedInHorizon && goal.currency !== "ARS" && (
                    <p
                      className="font-mono text-[10px] text-muted-foreground"
                      title="Costo estimado al momento de alcanzarla, ya inflacionado y al tipo de cambio proyectado"
                    >
                      ≈ {formatShort(costInDisplayCurrency, "ARS")} de ese momento
                    </p>
                  )}

                  <div className="mt-3 h-2 overflow-hidden rounded-full border-[1.5px] border-border bg-background">
                    <div className="h-full bg-grape" style={{ width: `${coveragePercent}%` }} />
                  </div>
                  <p className="mt-1 font-mono text-[10px] text-muted-foreground">{coveragePercent}% cubierto{(goal.paidAmount ?? 0) > 0 ? ` · ya pagaste ${formatShort(goal.paidAmount!, goal.currency)}` : " con lo que tenés hoy"}</p>

                  <div className="mt-3 flex items-center gap-1 border-t-[1.5px] border-dashed border-border pt-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={idx === 0}
                      onClick={() => handleMovePriority(idx, "up")}
                      aria-label={`Subir prioridad de ${goal.name}`}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={idx === goals.length - 1}
                      onClick={() => handleMovePriority(idx, "down")}
                      aria-label={`Bajar prioridad de ${goal.name}`}
                    >
                      <ArrowDown />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => handleOpenEditGoal(goal)}
                      aria-label={`Editar ${goal.name}`}
                      className="ml-auto"
                    >
                      <Pencil />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => handleRemoveGoal(goal)}
                      aria-label={`Eliminar ${goal.name}`}
                      className="hover:bg-destructive/10 hover:text-destructive"
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </li>
              )
            })}
          </ol>
        )}
      </section>

      <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
        <section className="space-y-3 rounded-2xl border-2 border-border bg-card p-4">
          <div>
            <h2 className="font-extrabold">Lo que ahorrás por mes</h2>
            <p className="text-xs text-muted-foreground">
              {savingsEstimate.monthsUsed > 0
                ? `Lo típico de tus últimos ${savingsEstimate.monthsUsed} meses completos. Escribí otro número para probar: no se guarda.`
                : "Todavía no hay un mes completo de movimientos. Escribí un número para probar."}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <NumberField label="Pesos" value={tryARS} placeholder={String(savingsEstimate.ARS)} onChange={setTryARS} />
            <NumberField label="Dólares" value={tryUSD} placeholder={String(savingsEstimate.USD)} onChange={setTryUSD} />
          </div>
          {(tryARS !== "" || tryUSD !== "") && (
            <Button size="sm" variant="outline" onClick={() => { setTryARS(""); setTryUSD("") }}>
              Volver a mi ahorro real
            </Button>
          )}
        </section>

        <details className="rounded-2xl border-2 border-border bg-card p-4">
          <summary className="cursor-pointer font-extrabold">Supuestos</summary>
          <p className="mt-1 text-xs text-muted-foreground">Por año, en porcentaje. Dólar de hoy: {formatShort(exchangeRate, "ARS")}.</p>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <NumberField label="Inflación" value={String(annualInflation)} onChange={(v) => updateMacroSettings({ annualInflation: percent(v) })} />
            <NumberField label="Suba del dólar" value={String(annualDevaluation)} onChange={(v) => updateMacroSettings({ annualDevaluation: percent(v) })} />
            <NumberField label="Rinden tus pesos" value={String(annualReturnARS)} onChange={(v) => updateProjectionSettings({ annualReturnARS: percent(v) })} />
            <NumberField label="Rinden tus dólares" value={String(annualReturnUSD)} onChange={(v) => updateProjectionSettings({ annualReturnUSD: percent(v) })} />
          </div>
        </details>
      </div>

      {/* Modal Dialog to Create or Edit Sequential Goals */}
      <GoalModal
        open={isGoalModalOpen}
        onOpenChange={setIsGoalModalOpen}
        currentGoal={editingGoal}
        onSaveGoal={handleSaveGoal}
        onRemoveGoal={async () => (editingGoal ? handleRemoveGoal(editingGoal) : false)}
      />
    </div>
  )
}

