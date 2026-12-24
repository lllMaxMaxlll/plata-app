/** Fechas de Argentina para lo que corre en el Worker, que vive en UTC. */

const FORMAT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Argentina/Buenos_Aires",
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
})

export function argentinaClock(now: Date): { date: string; hour: number; minute: number } {
  const parts = Object.fromEntries(FORMAT.formatToParts(now).map((p) => [p.type, p.value]))
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  }
}

/** El día de Argentina en que cayó un movimiento, "2026-12-23". */
export function argentinaDay(iso: string): string {
  return argentinaClock(new Date(iso)).date
}

/** Suma días a un "2026-12-23". Todo en UTC, así que no hay horario que lo corra. */
export function addDays(day: string, amount: number): string {
  const date = new Date(`${day}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() + amount)
  return date.toISOString().slice(0, 10)
}

/** 0 = lunes … 6 = domingo. */
export function weekday(day: string): number {
  return (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7
}
