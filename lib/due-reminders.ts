import { differenceInCalendarDays, parseISO } from "date-fns"
import { argentinaClock } from "./argentina-time.ts"
import { formatCurrency, type DueItem } from "./finance-data.ts"

/**
 * Qué vencimientos hay que avisar hoy por Telegram.
 *
 * Son tres avisos por vencimiento como mucho: al entrar en "avisarme N días
 * antes", el día que vence y cuando ya se pasó. La clave identifica cada uno,
 * así que un día sin cron no pierde el aviso: sale en la próxima pasada.
 */
export interface DueReminder {
  key: string
  text: string
}

/** De 9 a 20: el cron corre siempre, pero nadie quiere un aviso a las 3 AM. */
const FIRST_HOUR = 9
const LAST_HOUR = 20

/** El cron corre cada 5 minutos por el mercado; esto va una vez por hora. */
export function shouldCheckReminders(now: Date): boolean {
  const { hour, minute } = argentinaClock(now)
  return hour >= FIRST_HOUR && hour <= LAST_HOUR && minute < 5
}

function when(days: number): string {
  if (days < -1) return `venció hace ${-days} días`
  if (days === -1) return "venció ayer"
  if (days === 0) return "vence hoy"
  if (days === 1) return "vence mañana"
  return `vence en ${days} días`
}

export function dueReminders(items: DueItem[], today: string): DueReminder[] {
  return items
    .filter((item) => item.status === "pending")
    .map((item) => ({ item, days: differenceInCalendarDays(parseISO(item.dueDate), parseISO(today)) }))
    .filter(({ item, days }) => Number.isFinite(days) && days <= Math.max(item.reminderDaysBefore, 0))
    .sort((a, b) => a.days - b.days)
    .map(({ item, days }) => ({
      key: `due:${item.id}:${item.dueDate}:${days > 0 ? "soon" : days === 0 ? "today" : "overdue"}`,
      text: `• ${item.title}: ${formatCurrency(item.amount, item.currency)}, ${when(days)}`,
    }))
}

export function reminderMessage(reminders: DueReminder[]): string {
  return `📅 Vencimientos\n\n${reminders.map((r) => r.text).join("\n")}\n\nCuando lo pagues, marcalo en Agenda.`
}
