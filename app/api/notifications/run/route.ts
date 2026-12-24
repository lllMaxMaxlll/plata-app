import { getCloudflareContext } from "@opennextjs/cloudflare"
import { NextResponse } from "next/server"
import { argentinaClock, weekday } from "@/lib/argentina-time"
import { connect, readTransactions, type BotClient } from "@/lib/bot-session"
import { dueReminders, reminderMessage } from "@/lib/due-reminders"
import type { DueItem } from "@/lib/finance-data"
import type { MarketKV } from "@/lib/market-service"
import { findPayday, paydayHistoryStart, paydayMessage } from "@/lib/payday"
import { sameSecret } from "@/lib/secret"
import { toDueItem } from "@/lib/supabase/mappers"
import { allowedChatId, sendMessage, telegramConfigured } from "@/lib/telegram-api"
import { weeklySummary, weeklySummaryStart } from "@/lib/weekly-summary"

/**
 * Los avisos por Telegram que salen solos: vencimientos, resumen semanal y plan del día de cobro. Lo
 * llama cada hora el cron de `worker.mjs`, desde adentro del Worker: es una ruta
 * y no código del cron para poder usar la misma sesión que el bot.
 *
 * El secreto es el del webhook de Telegram, que ya existe siempre que el bot ande.
 */

/** Más que lo que un vencimiento puede quedar pendiente sin que cambie de fecha. */
const REMEMBER_SECONDS = 90 * 86400

/** El domingo a la noche, con la semana prácticamente cerrada. */
const SUNDAY = 6
const WEEKLY_HOUR = 19

/** Manda `text` y anota las claves. Se anota después: si Telegram falla, se reintenta a la hora. */
async function deliver(kv: MarketKV, keys: string[], text: string): Promise<void> {
  if (!(await sendMessage(allowedChatId()!, text))) throw new Error("Telegram no aceptó el aviso")
  await Promise.all(keys.map((key) => kv.put(key, "true", { expirationTtl: REMEMBER_SECONDS })))
}

const alreadySent = async (kv: MarketKV, key: string) => Boolean(await kv.get<boolean>(key, "json"))

async function remindDueItems(kv: MarketKV, items: DueItem[], today: string): Promise<number> {
  const candidates = dueReminders(items, today)
  const sent = await Promise.all(candidates.map((r) => alreadySent(kv, r.key)))
  const pending = candidates.filter((_, i) => !sent[i])
  if (pending.length) await deliver(kv, pending.map((r) => r.key), reminderMessage(pending))
  return pending.length
}

async function readFixedCategories(supabase: BotClient): Promise<string[]> {
  const { data, error } = await supabase.from("categories").select("name").eq("is_fixed", true)
  if (error) throw new Error(error.message)
  return data.map((c) => c.name)
}

/** Cuando entra el sueldo, cargado por donde sea: por correo, por el bot o a mano. */
async function sendPaydayPlan(kv: MarketKV, supabase: BotClient, today: string) {
  const transactions = await readTransactions(supabase, paydayHistoryStart(today))
  const salary = findPayday(transactions, today)
  if (!salary || (await alreadySent(kv, `payday:${salary.id}`))) return 0

  const [fixed, settings] = await Promise.all([
    readFixedCategories(supabase),
    supabase.from("user_settings").select("exchange_rate").maybeSingle(),
  ])
  const rate = Number(settings.data?.exchange_rate) || null
  await deliver(kv, [`payday:${salary.id}`], paydayMessage(salary, transactions, fixed, rate, today))
  return 1
}

async function sendWeekly(kv: MarketKV, supabase: BotClient, items: DueItem[], today: string, hour: number) {
  const key = `weekly:${today}`
  if (weekday(today) !== SUNDAY || hour < WEEKLY_HOUR || (await alreadySent(kv, key))) return 0
  const [transactions, fixed] = await Promise.all([
    readTransactions(supabase, weeklySummaryStart(today)),
    readFixedCategories(supabase),
  ])
  await deliver(kv, [key], weeklySummary(transactions, items, fixed, today))
  return 1
}

export async function POST(request: Request) {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET
  if (!secret || !sameSecret(request.headers.get("x-cron-secret") ?? "", secret)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 })
  }

  const kv = (getCloudflareContext().env as { MARKET_MONITOR?: MarketKV }).MARKET_MONITOR
  // Sin dónde anotar lo avisado, repetiría el mismo mensaje cada hora.
  if (!kv || !telegramConfigured()) {
    return NextResponse.json({ error: "Falta MARKET_MONITOR o el bot." }, { status: 503 })
  }

  try {
    const session = await connect()
    if (!session) return NextResponse.json({ error: "El bot no pudo iniciar sesión." }, { status: 503 })
    const { supabase } = session

    const { data, error } = await supabase.from("due_items").select("*").eq("status", "pending")
    if (error) throw new Error(error.message)
    const items = (data ?? []).map(toDueItem)
    const { date, hour } = argentinaClock(new Date())

    // Que un aviso falle no puede callar al otro.
    const [due, weekly, payday] = await Promise.allSettled([
      remindDueItems(kv, items, date),
      sendWeekly(kv, supabase, items, date, hour),
      sendPaydayPlan(kv, supabase, date),
    ])
    const failed = [due, weekly, payday].filter((r) => r.status === "rejected")
    for (const { reason } of failed) console.error("[avisos] falló:", reason)
    return NextResponse.json(
      {
        due: due.status === "fulfilled" ? due.value : "error",
        weekly: weekly.status === "fulfilled" ? weekly.value : "error",
        payday: payday.status === "fulfilled" ? payday.value : "error",
      },
      { status: failed.length ? 502 : 200 }
    )
  } catch (error) {
    console.error("[avisos] falló la revisión:", error)
    return NextResponse.json({ error: "No se pudieron revisar los avisos." }, { status: 500 })
  }
}
