"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { Check, Copy, CreditCard, Plus, RefreshCw, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { getSupabase } from "@/lib/supabase/client"
import type { Database } from "@/lib/database.types"
import { formatCurrency, type Account } from "@/lib/finance-data"
import { relativeDate } from "@/lib/relative-date"
import { cardKey, resolveWalletAccount, WALLET_STATUS_LABELS, MAX_CARD_NAME } from "@/lib/wallet"
import { cn } from "@/lib/utils"
import { useFinance } from "./finance-provider"
import { useConfirm } from "./confirm-dialog"
import { PageHeader } from "./page-header"
import { OptionSelect } from "./option-select"
import { Pagination } from "./pagination"
import { IconTile, pageClass } from "./lucas-ui"

type CardRow = Database["public"]["Tables"]["wallet_cards"]["Row"]
type EventRow = Database["public"]["Tables"]["wallet_events"]["Row"]

const PAGE_SIZE = 15
/** Valor del select para "sin vínculo": la ruta busca la cuenta por nombre. */
const AUTO = "auto"

/** Postgres dice 42P01 si la tabla no existe: falta aplicar la migración. */
function isMissingTable(error: { code?: string; message?: string } | null) {
  return Boolean(error && (error.code === "42P01" || error.code === "PGRST205" || /does not exist|schema cache/i.test(error.message ?? "")))
}

const MISSING_MIGRATION =
  "Falta aplicar la migración de Wallet en Supabase (supabase/migrations/20261213120000_wallet_cards.sql)."

function dateTime(iso: string) {
  return new Date(iso).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short" })
}

/**
 * Administración del atajo de Apple Wallet: las tarjetas que llegaron, con
 * qué cuenta va cada una, y la bitácora de llamadas a /api/wallet.
 *
 * Lee y escribe directo contra Supabase con la sesión del navegador: las RLS
 * ya limitan todo a tus filas, y así no hace falta otra ruta de API.
 */
export function WalletAdminView() {
  return (
    <div className={pageClass}>
      <PageHeader route="wallet" description="Las tarjetas que registra el atajo de iOS, y cada llamada que hizo." />
      <div className="mt-4 grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="space-y-5">
          <CardsSection />
          <SetupSection />
        </div>
        <EventsSection />
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Tarjetas
// ---------------------------------------------------------------------------

function CardsSection() {
  const { accounts, user } = useFinance()
  const confirm = useConfirm()
  const [cards, setCards] = useState<CardRow[] | null>(null)
  const [error, setError] = useState("")
  const [busyId, setBusyId] = useState<string | null>(null)
  const [newName, setNewName] = useState("")
  const [newAccount, setNewAccount] = useState<string>(AUTO)
  const [adding, setAdding] = useState(false)

  const load = useCallback(async () => {
    const { data, error } = await getSupabase()
      .from("wallet_cards")
      .select("*")
      .order("last_seen_at", { ascending: false, nullsFirst: false })
      .order("name")
    if (error) {
      setError(isMissingTable(error) ? MISSING_MIGRATION : error.message)
      setCards([])
      return
    }
    setError("")
    setCards(data ?? [])
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function link(card: CardRow, value: string) {
    setBusyId(card.id)
    const accountId = value === AUTO ? null : value
    const { error } = await getSupabase().from("wallet_cards").update({ account_id: accountId }).eq("id", card.id)
    setBusyId(null)
    if (error) return toast.error(error.message)
    setCards((list) => list?.map((c) => (c.id === card.id ? { ...c, account_id: accountId } : c)) ?? null)
    const account = accounts.find((a) => a.id === accountId)
    toast.success(account ? `“${card.name}” va a ${account.name}.` : `“${card.name}” vuelve a buscar la cuenta por nombre.`)
  }

  async function remove(card: CardRow) {
    const ok = await confirm({
      title: `¿Eliminar la tarjeta “${card.name}”?`,
      description:
        "Se borra el vínculo con la cuenta. Los gastos ya registrados no cambian, y si volvés a pagar con esta tarjeta, aparece de nuevo sin vincular.",
    })
    if (!ok) return
    setBusyId(card.id)
    const { error } = await getSupabase().from("wallet_cards").delete().eq("id", card.id)
    setBusyId(null)
    if (error) return toast.error(error.message)
    setCards((list) => list?.filter((c) => c.id !== card.id) ?? null)
    toast.success("Tarjeta eliminada.")
  }

  async function add(e: React.FormEvent) {
    e.preventDefault()
    const name = newName.trim().slice(0, MAX_CARD_NAME)
    if (!name || !user) return
    setAdding(true)
    const { data, error } = await getSupabase()
      .from("wallet_cards")
      .insert({ user_id: user.uid, name, name_key: cardKey(name), account_id: newAccount === AUTO ? null : newAccount })
      .select("*")
      .single()
    setAdding(false)
    if (error) {
      toast.error(error.code === "23505" ? `Ya tenés una tarjeta llamada “${name}”.` : error.message)
      return
    }
    setCards((list) => [...(list ?? []), data])
    setNewName("")
    setNewAccount(AUTO)
    toast.success(`Tarjeta “${name}” agregada.`)
  }

  const accountOptions = (card: string) => {
    const auto = resolveWalletAccount({ card, account: "" }, accounts, new Map())
    const autoLabel =
      auto.status === "ok"
        ? `Automática → ${auto.account.name}`
        : auto.status === "ambiguous"
          ? "Automática (varias coinciden: te pregunta)"
          : "Automática (ninguna coincide: te pregunta)"
    return [
      { value: AUTO, label: autoLabel },
      ...accounts.map((a) => ({ value: a.id, label: `${a.name} · ${a.currency}` })),
    ]
  }

  return (
    <section className="space-y-3 rounded-2xl border-2 border-border bg-card p-4">
      <div className="flex items-start gap-3">
        <IconTile Icon={CreditCard} className="bg-sky" />
        <div className="min-w-0">
          <p className="font-bold">Tarjetas</p>
          <p className="text-xs text-muted-foreground">
            Aparecen solas la primera vez que pagás con ellas. Elegí a qué cuenta va cada una; en automático, la busca
            por nombre.
          </p>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {cards === null ? (
        <Skeleton className="h-24 w-full" />
      ) : cards.length === 0 && !error ? (
        <p className="rounded-xl border-2 border-dashed border-border p-4 text-center text-sm text-muted-foreground">
          Todavía no llegó ningún pago. Cuando pagues con Wallet, la tarjeta va a aparecer acá.
        </p>
      ) : (
        <ul className="space-y-2.5">
          {cards.map((card) => (
            <li key={card.id} className="space-y-2 rounded-xl border-2 border-border p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-bold">{card.name}</p>
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {card.last_seen_at ? `Último pago: ${relativeDate(card.last_seen_at)}` : "Agregada a mano, sin pagos todavía"}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={busyId === card.id}
                  onClick={() => void remove(card)}
                  aria-label={`Eliminar ${card.name}`}
                >
                  <Trash2 className="text-destructive" />
                </Button>
              </div>
              <OptionSelect
                ariaLabel={`Cuenta de ${card.name}`}
                value={card.account_id ?? AUTO}
                onValueChange={(value) => void link(card, value)}
                options={accountOptions(card.name)}
                className={cn(busyId === card.id && "opacity-50")}
              />
            </li>
          ))}
        </ul>
      )}

      {!error && (
        <form onSubmit={add} className="space-y-2 border-t-[1.5px] border-dashed border-border pt-3">
          <p className="text-xs font-semibold">Agregar una tarjeta antes de usarla</p>
          <Input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            maxLength={MAX_CARD_NAME}
            placeholder="Nombre exacto en Wallet, ej. ARQ Visa"
            aria-label="Nombre de la tarjeta"
          />
          <div className="flex gap-2">
            <OptionSelect
              ariaLabel="Cuenta de la tarjeta nueva"
              value={newAccount}
              onValueChange={setNewAccount}
              options={accountOptions(newName)}
            />
            <Button type="submit" disabled={adding || !newName.trim()} className="shrink-0">
              <Plus />
              Agregar
            </Button>
          </div>
        </form>
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Cómo configurarlo
// ---------------------------------------------------------------------------

function SetupSection() {
  const [origin, setOrigin] = useState("")
  const [copied, setCopied] = useState(false)
  // window sólo existe en el cliente; leerlo en el render rompería la hidratación.
  useEffect(() => setOrigin(window.location.origin), [])
  const url = origin ? `${origin}/api/wallet` : "/api/wallet"

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error("No se pudo copiar.")
    }
  }

  return (
    <section className="space-y-2.5 rounded-2xl border-2 border-border bg-card p-4 text-sm">
      <p className="font-bold">Cómo se configura</p>
      <div className="flex items-center gap-2 rounded-xl border-2 border-border bg-muted px-2.5 py-1.5">
        <code className="min-w-0 flex-1 truncate font-mono text-xs">{url}</code>
        <Button type="button" variant="ghost" size="icon-sm" onClick={() => void copy()} aria-label="Copiar URL">
          {copied ? <Check /> : <Copy />}
        </Button>
      </div>
      <ol className="list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
        <li>Atajos → Automatización → Transacción, con tus tarjetas y “Ejecutar inmediatamente”.</li>
        <li>
          Obtener contenido de URL: POST a esa dirección, encabezado <code>Authorization: Bearer &lt;secreto&gt;</code>.
        </li>
        <li>
          Cuerpo JSON: <code>amount</code> → Importe, <code>merchant</code> → Comercio, <code>card</code> → Tarjeta.
        </li>
      </ol>
      <p className="text-xs text-muted-foreground">
        El secreto es <code>WALLET_WEBHOOK_SECRET</code>, en Cloudflare. Las llamadas con un secreto incorrecto no
        aparecen en la bitácora.
      </p>
    </section>
  )
}

// ---------------------------------------------------------------------------
// Bitácora
// ---------------------------------------------------------------------------

const TONES = {
  ok: "border-transparent bg-lime text-ink",
  warn: "border-transparent bg-amber-200 text-amber-950 dark:bg-amber-400/25 dark:text-amber-100",
  error: "border-transparent bg-destructive/15 text-destructive",
  muted: "border-border bg-muted text-muted-foreground",
} as const

function StatusBadge({ status }: { status: EventRow["status"] }) {
  const { label, tone } = WALLET_STATUS_LABELS[status]
  return (
    <span className={cn("inline-flex shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold uppercase", TONES[tone])}>
      {label}
    </span>
  )
}

function amountText(event: EventRow, account: Account | undefined) {
  if (event.amount !== null && account) return formatCurrency(event.amount, account.currency)
  return event.amount_raw ?? "—"
}

function EventsSection() {
  const { accounts } = useFinance()
  const [events, setEvents] = useState<EventRow[] | null>(null)
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(0)
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  const accountsById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts])

  const load = useCallback(async (target: number) => {
    setLoading(true)
    const from = target * PAGE_SIZE
    const { data, count, error } = await getSupabase()
      .from("wallet_events")
      .select("*", { count: "exact" })
      .order("received_at", { ascending: false })
      .range(from, from + PAGE_SIZE - 1)
    setLoading(false)
    if (error) {
      setError(isMissingTable(error) ? MISSING_MIGRATION : error.message)
      setEvents([])
      return
    }
    setError("")
    setEvents(data ?? [])
    setTotal(count ?? 0)
  }, [])

  useEffect(() => {
    void load(page)
  }, [load, page])

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))

  return (
    <section className="space-y-3 rounded-2xl border-2 border-border bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-bold">Bitácora de llamadas</p>
          <p className="text-xs text-muted-foreground">
            Cada vez que el atajo llamó a la API con el secreto correcto{total ? ` · ${total} en total` : ""}.
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => void load(page)}>
          <RefreshCw className={cn(loading && "animate-spin")} />
          Actualizar
        </Button>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {events === null ? (
        <Skeleton className="h-48 w-full" />
      ) : events.length === 0 && !error ? (
        <p className="rounded-xl border-2 border-dashed border-border p-4 text-center text-sm text-muted-foreground">
          Sin llamadas todavía.
        </p>
      ) : (
        <>
          {/* Mobile: tarjetas apiladas; una tabla de seis columnas no entra. */}
          <ul className="space-y-2 md:hidden">
            {events.map((event) => {
              const account = event.account_id ? accountsById.get(event.account_id) : undefined
              return (
                <li key={event.id} className="space-y-1 rounded-xl border-2 border-border p-3 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <StatusBadge status={event.status} />
                    <span className="font-mono text-[11px] text-muted-foreground">{dateTime(event.received_at)}</span>
                  </div>
                  <p className="flex justify-between gap-2">
                    <span className="truncate font-bold">{event.merchant || "Sin comercio"}</span>
                    <span className="shrink-0 font-mono font-semibold">{amountText(event, account)}</span>
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {event.card || "Sin tarjeta"}
                    {account ? ` → ${account.name}` : ""}
                  </p>
                  {event.message && <p className="text-xs break-words text-muted-foreground">{event.message}</p>}
                </li>
              )
            })}
          </ul>

          <div className="hidden md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Fecha</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead>Tarjeta</TableHead>
                  <TableHead>Comercio</TableHead>
                  <TableHead className="text-right">Importe</TableHead>
                  <TableHead>Cuenta</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {events.map((event) => {
                  const account = event.account_id ? accountsById.get(event.account_id) : undefined
                  return (
                    <TableRow key={event.id} title={event.message ?? undefined}>
                      <TableCell className="font-mono text-xs whitespace-nowrap">{dateTime(event.received_at)}</TableCell>
                      <TableCell>
                        <StatusBadge status={event.status} />
                      </TableCell>
                      <TableCell className="max-w-32 truncate">{event.card || "—"}</TableCell>
                      <TableCell className="max-w-40 truncate">{event.merchant || "—"}</TableCell>
                      <TableCell className="text-right font-mono whitespace-nowrap">{amountText(event, account)}</TableCell>
                      <TableCell className="max-w-32 truncate">{account?.name ?? "—"}</TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
            <p className="mt-2 text-[11px] text-muted-foreground">Pasá el mouse por una fila para ver la respuesta completa.</p>
          </div>

          <Pagination page={page} pageCount={pageCount} onPageChange={setPage} />
        </>
      )}
    </section>
  )
}
