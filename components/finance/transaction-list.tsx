"use client"

import type { ReactNode } from "react"
import { ArrowDownLeft, ArrowLeftRight } from "lucide-react"
import { accountLabel, formatShort, type Transaction, transactionCurrency } from "@/lib/finance-data"
import { useFinance } from "./finance-provider"
import { useUI } from "./ui-context"
import { cn, clickableRowProps, focusRing } from "@/lib/utils"
import { relativeDate } from "@/lib/relative-date"
import { IconTile } from "./lucas-ui"
import { categoryIcon, useCategoryColor } from "./use-category-style"

function TransactionRow({
  tx,
  onEditTransaction,
  showDate,
}: {
  tx: Transaction
  onEditTransaction?: (tx: Transaction) => void
  showDate: boolean
}) {
  const { getAccount, vehicles } = useFinance()
  const { mask } = useUI()
  const colorOf = useCategoryColor()
  const account = getAccount(tx.accountId)
  const toAccount = tx.toAccountId ? getAccount(tx.toAccountId) : undefined
  const vehicle = tx.vehicleId ? vehicles?.find((v) => v.id === tx.vehicleId) : undefined

  const config = {
    income: { Icon: ArrowDownLeft, tile: "bg-success/15 text-success", color: undefined, sign: "+", amountClass: "text-success" },
    expense: { Icon: categoryIcon(tx.category), tile: "", color: colorOf(tx.category), sign: "−", amountClass: "text-foreground" },
    transfer: { Icon: ArrowLeftRight, tile: "bg-muted text-foreground", color: undefined, sign: "", amountClass: "text-muted-foreground" },
  }[tx.type]

  const subtitle =
    tx.type === "transfer"
      ? `${accountLabel(account)} → ${accountLabel(toAccount)}`
      : vehicle
      ? `${tx.category} (${vehicle.name}) · ${accountLabel(account)}`
      : `${tx.category} · ${accountLabel(account)}`

  return (
    <li
      {...clickableRowProps(
        () => onEditTransaction?.(tx),
        `Editar movimiento ${tx.note || tx.category}`
      )}
      className={cn(
        "-mx-1.5 flex cursor-pointer items-center gap-3 rounded-lg px-1.5 py-2.5 transition-colors hover:bg-muted",
        focusRing
      )}
    >
      <IconTile Icon={config.Icon} className={config.tile} color={config.color} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">
          {tx.note || tx.category}
        </p>
        <p className="truncate text-xs text-muted-foreground">{subtitle}</p>
      </div>
      <div className="shrink-0 text-right">
        <p className={cn("font-mono text-sm font-semibold", config.amountClass)}>
          {mask(`${config.sign}${formatShort(tx.amount, transactionCurrency(tx, account) ?? "ARS")}`)}
        </p>
        {showDate && <p className="text-xs text-muted-foreground">{relativeDate(tx.date)}</p>}
      </div>
    </li>
  )
}

export function TransactionList({
  transactions,
  onEditTransaction,
  empty = "No hay movimientos.",
  showDate = true,
}: {
  transactions: Transaction[]
  onEditTransaction?: (tx: Transaction) => void
  /** Qué mostrar sin movimientos: depende de si hay un filtro aplicado o no. */
  empty?: ReactNode
  /** false cuando la lista ya viene agrupada por día y la fecha sobra. */
  showDate?: boolean
}) {
  if (transactions.length === 0) {
    return (
      <div className="my-2 flex flex-col items-center gap-3 rounded-xl border-2 border-dashed border-border py-8 text-center text-sm text-muted-foreground">
        {empty}
      </div>
    )
  }
  return (
    <ul className="divide-y-[1.5px] divide-dashed divide-foreground/15">
      {transactions.map((tx) => (
        <TransactionRow key={tx.id} tx={tx} onEditTransaction={onEditTransaction} showDate={showDate} />
      ))}
    </ul>
  )
}

