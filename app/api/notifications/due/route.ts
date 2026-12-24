import { getCloudflareContext } from "@opennextjs/cloudflare"
import { NextResponse } from "next/server"
import { connect } from "@/lib/bot-session"
import { argentinaClock, dueReminders, reminderMessage } from "@/lib/due-reminders"
import type { MarketKV } from "@/lib/market-service"
import { sameSecret } from "@/lib/secret"
import { toDueItem } from "@/lib/supabase/mappers"
import { allowedChatId, sendMessage, telegramConfigured } from "@/lib/telegram-api"

/**
 * Avisa por Telegram los vencimientos. Lo llama el cron de `worker.mjs`, desde
 * adentro del Worker: es una ruta y no código del cron para poder usar la misma
 * sesión que el bot.
 *
 * El secreto es el del webhook de Telegram, que ya existe siempre que el bot ande.
 */

/** Más que lo que un vencimiento puede quedar pendiente sin que cambie de fecha. */
const REMEMBER_SECONDS = 90 * 86400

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

    const { data, error } = await session.supabase.from("due_items").select("*").eq("status", "pending")
    if (error) throw new Error(error.message)

    const candidates = dueReminders((data ?? []).map(toDueItem), argentinaClock(new Date()).date)
    const sent = await Promise.all(candidates.map((r) => kv.get<boolean>(r.key, "json")))
    const pending = candidates.filter((_, i) => !sent[i])
    if (pending.length === 0) return NextResponse.json({ sent: 0 })

    // Se anota después de mandar: si Telegram falla, se reintenta a la hora.
    if (!(await sendMessage(allowedChatId()!, reminderMessage(pending)))) {
      return NextResponse.json({ error: "Telegram no aceptó el aviso." }, { status: 502 })
    }
    await Promise.all(pending.map((r) => kv.put(r.key, "true", { expirationTtl: REMEMBER_SECONDS })))
    return NextResponse.json({ sent: pending.length })
  } catch (error) {
    console.error("[vencimientos] falló el aviso:", error)
    return NextResponse.json({ error: "No se pudieron revisar los vencimientos." }, { status: 500 })
  }
}
