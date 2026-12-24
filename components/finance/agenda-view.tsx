"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { addDays, format, isSameDay, parseISO } from "date-fns"
import { es } from "date-fns/locale"
import { Car, Pencil, Plus, RotateCcw } from "lucide-react"
import { formatShort, type DueItem } from "@/lib/finance-data"
import type { AgendaItem } from "@/lib/agenda"
import { ROUTES, vehicleServiceHref } from "@/lib/routes"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { useFinance } from "./finance-provider"
import { useUI } from "./ui-context"
import { useAgenda } from "./use-lucas-data"
import { IconTile, Pill, agendaIcon, agendaTone, agendaWhen, pageClass } from "./lucas-ui"
import { PageHeader } from "./page-header"
import { PayVencimientoModal } from "./pay-vencimiento-modal"
import { VencimientoSheet } from "./vencimiento-sheet"

/**
 * Agenda: todo lo que tiene fecha o kilometraje, en una sola línea de tiempo.
 * Los vencimientos se pagan desde la tarjeta; el service del vehículo lleva a
 * su ficha. Abajo está la lista completa, que es donde se editan.
 */
export function AgendaView() {
  const { mask } = useUI()
  const agenda = useAgenda(30)
  const [now] = useState(() => new Date())
  const [paying, setPaying] = useState<DueItem | null>(null)
  // null: cerrado. "new": uno nuevo. Si no, el que se edita.
  const [editing, setEditing] = useState<DueItem | "new" | null>(null)

  const week = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(now, i)), [now])
  const busyDays = useMemo(
    () =>
      agenda
        .map((item) => item.date)
        .filter((d): d is string => Boolean(d))
        .map((d) => parseISO(d)),
    [agenda]
  )

  const groups: { title: string; items: AgendaItem[] }[] = [
    { title: "Vencido", items: agenda.filter((i) => i.urgency === "overdue") },
    { title: "Esta semana", items: agenda.filter((i) => i.urgency !== "overdue" && i.daysUntil !== null && i.daysUntil <= 7) },
    // Un service sin fecha no es "esta semana": lo que apura son los km.
    { title: "Por kilometraje", items: agenda.filter((i) => i.urgency !== "overdue" && i.daysUntil === null) },
    { title: "Más adelante", items: agenda.filter((i) => i.urgency !== "overdue" && i.daysUntil !== null && i.daysUntil > 7) },
  ].filter((g) => g.items.length > 0)

  // Lo que hay que pagar en la semana, vencidos incluidos: el número que
  // importa para saber si alcanza la plata de la cuenta.
  const toPay = agenda.filter(
    (i): i is Extract<AgendaItem, { kind: "due" }> => i.kind === "due" && (i.daysUntil ?? 0) <= 7
  )
  const toPayARS = toPay.filter((i) => i.currency === "ARS").reduce((sum, i) => sum + i.amount, 0)
  const toPayUSD = toPay.filter((i) => i.currency === "USD").reduce((sum, i) => sum + i.amount, 0)
  const overdue = agenda.filter((i) => i.urgency === "overdue").length

  return (
    <div className={pageClass}>
      <PageHeader
        route="agenda"
        description="Vencimientos y services en una sola línea de tiempo."
        actions={
          <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
            <Plus />
            Vencimiento
          </Button>
        }
      />

      <div className="mt-4 grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <aside className="space-y-4 lg:sticky lg:top-0 lg:col-start-2 lg:row-start-1">
          <ol className="grid grid-cols-7 gap-1.5" aria-label="Próximos 7 días">
            {week.map((day, i) => {
              const busy = busyDays.some((d) => isSameDay(d, day))
              return (
                <li
                  key={day.toISOString()}
                  className={cn(
                    "rounded-[10px] border-2 border-border py-1.5 text-center",
                    i === 0 ? "border-foreground bg-foreground text-background" : busy ? "bg-coral text-ink" : "bg-card"
                  )}
                >
                  <span className="block text-xs font-semibold">{format(day, "EEEEEE", { locale: es })}</span>
                  <span className="block text-base font-extrabold leading-tight">{format(day, "d")}</span>
                </li>
              )
            })}
          </ol>

          <section className="rounded-2xl border-2 border-line bg-card p-4 text-card-foreground shadow-md">
            <p className="text-sm font-bold">A pagar esta semana</p>
            <p className="mt-1 text-3xl font-extrabold tracking-tighter">{mask(formatShort(toPayARS, "ARS"))}</p>
            {toPayUSD > 0 && <p className="text-lg font-extrabold">+ {mask(formatShort(toPayUSD, "USD"))}</p>}
            <p className="mt-2 text-xs">
              {toPay.length} {toPay.length === 1 ? "vencimiento" : "vencimientos"}
              {overdue > 0 && ` · ${overdue} ${overdue === 1 ? "vencido" : "vencidos"}`}
            </p>
          </section>

          <Button render={<Link href={ROUTES.vehicles.href} />} nativeButton={false} variant="outline" className="w-full">
            <Car />
            Vehículos
          </Button>
        </aside>

        <div className="space-y-6 lg:col-start-1 lg:row-start-1">
          {groups.length === 0 ? (
            <div className="rounded-2xl border-2 border-dashed border-border px-4 py-10 text-center">
              <p className="text-lg font-extrabold">Estás al día 🙌</p>
              <p className="mt-1 text-sm text-muted-foreground">Nada vence ni toca service en los próximos 30 días.</p>
            </div>
          ) : (
            groups.map((group) => (
              <section key={group.title}>
                <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {group.title}
                </h2>
                <ul className="space-y-2.5">
                  {group.items.map((item) => (
                    <AgendaCard key={item.id} item={item} onPay={setPaying} />
                  ))}
                </ul>
              </section>
            ))
          )}
          <AllDueItems onEdit={setEditing} />
        </div>
      </div>

      <PayVencimientoModal open={paying !== null} onClose={() => setPaying(null)} item={paying} />
      <VencimientoSheet open={editing !== null} onClose={() => setEditing(null)} item={editing === "new" ? null : editing} />
    </div>
  )
}

const FREQUENCY_LABELS: Record<DueItem["frequency"], string> = {
  monthly: "mensual",
  biweekly: "quincenal",
  yearly: "anual",
  one_time: "única vez",
}

/** Todos los vencimientos cargados, también los lejanos y los pagados: acá se editan. */
function AllDueItems({ onEdit }: { onEdit: (item: DueItem) => void }) {
  const { dueItems, markDueItemAsPending } = useFinance()
  const { mask } = useUI()
  const items = useMemo(
    () =>
      [...dueItems].sort(
        (a, b) => Number(a.status === "paid") - Number(b.status === "paid") || a.dueDate.localeCompare(b.dueDate)
      ),
    [dueItems]
  )
  if (items.length === 0) return null

  return (
    <section>
      <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        Todos los vencimientos
      </h2>
      <ul className="divide-y-[1.5px] divide-dashed divide-border rounded-2xl border-2 border-border bg-card px-3.5">
        {items.map((item) => {
          const paid = item.status === "paid"
          return (
            <li key={item.id} className="flex items-center gap-2 py-2.5">
              <span className={cn("min-w-0 flex-1", paid && "text-muted-foreground")}>
                <span className="block truncate text-sm font-bold">{item.title}</span>
                <span className="block text-xs text-muted-foreground">
                  {paid ? "pagado" : `vence ${format(parseISO(item.dueDate), "d/M/yyyy")}`} · {FREQUENCY_LABELS[item.frequency]}
                </span>
              </span>
              <span className="font-mono text-sm font-semibold">{mask(formatShort(item.amount, item.currency))}</span>
              {paid && (
                <Button size="icon-sm" variant="ghost" onClick={() => void markDueItemAsPending(item.id)} aria-label={`Marcar ${item.title} como pendiente`}>
                  <RotateCcw />
                </Button>
              )}
              <Button size="icon-sm" variant="ghost" onClick={() => onEdit(item)} aria-label={`Editar ${item.title}`}>
                <Pencil />
              </Button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function AgendaCard({ item, onPay }: { item: AgendaItem; onPay: (item: DueItem) => void }) {
  const { vehicles, getAccount } = useFinance()
  const { mask } = useUI()
  const vehicle = item.kind === "service" ? vehicles.find((v) => v.id === item.vehicleId) : undefined
  const account = item.kind === "due" && item.accountId ? getAccount(item.accountId) : undefined

  return (
    <li
      className={cn(
        "rounded-2xl border-2 border-border p-3.5",
        item.urgency === "overdue" ? "bg-coral/25" : "bg-card"
      )}
    >
      <div className="flex items-start gap-3">
        <IconTile Icon={agendaIcon(item, vehicle?.type)} className={agendaTone(item)} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-bold">{item.title}</p>
          <p className="text-xs text-muted-foreground">
            {agendaWhen(item)}
            {item.kind === "due" && ` · vence ${format(parseISO(item.date), "d/M")}`}
            {account && ` · ${account.name}`}
          </p>
        </div>
        {item.kind === "due" ? (
          <span className="shrink-0 font-mono text-sm font-semibold">{mask(formatShort(item.amount, item.currency))}</span>
        ) : item.kmLeft !== null ? (
          <Pill tone={item.urgency === "later" ? "plain" : "coral"}>
            {item.kmLeft <= 0 ? "ya toca" : `${item.kmLeft.toLocaleString("es-AR")} km`}
          </Pill>
        ) : null}
      </div>

      {item.kind === "service" && item.progress !== null && (
        <div className="mt-3">
          <div className="h-2 overflow-hidden rounded-full border-[1.5px] border-border bg-background">
            <div className="h-full bg-foreground" style={{ width: `${item.progress * 100}%` }} />
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            vas {item.currentOdometer.toLocaleString("es-AR")} km · service a los{" "}
            {item.targetOdometer?.toLocaleString("es-AR")} km
          </p>
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {item.kind === "due" ? (
          <Button size="sm" variant={(item.daysUntil ?? 0) <= 7 ? "default" : "outline"} onClick={() => onPay(item.item)}>
            {account ? `Pagar con ${account.name}` : "Pagar"}
          </Button>
        ) : (
          <Button size="sm" variant="outline" render={<Link href={vehicleServiceHref(item.vehicleId)} />} nativeButton={false}>
            Registrar service
          </Button>
        )}
      </div>
    </li>
  )
}
