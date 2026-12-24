// OpenNext generates this module before Wrangler bundles this entrypoint.
import app from './.open-next/worker.js'
export * from './.open-next/worker.js'
import { shouldCheckReminders } from './lib/due-reminders.ts'
import { runMarketMonitor } from './lib/market-service.ts'

async function remindDueItems(env, ctx, now) {
  if (!env.TELEGRAM_WEBHOOK_SECRET || !shouldCheckReminders(now)) return
  // No sale a la red: le habla a la app directamente. El dominio no importa.
  const response = await app.fetch(new Request('https://plata.internal/api/notifications/due', {
    method: 'POST', headers: { 'x-cron-secret': env.TELEGRAM_WEBHOOK_SECRET },
  }), env, ctx)
  if (!response.ok) console.error(`[vencimientos] ${response.status}: ${await response.text()}`)
}

const worker = {
  fetch: app.fetch,
  async scheduled(controller, env, ctx) {
    const now = new Date(controller.scheduledTime)
    // Que una falle no puede dejar sin correr a la otra.
    const results = await Promise.allSettled([runMarketMonitor(env, now), remindDueItems(env, ctx, now)])
    for (const result of results) if (result.status === 'rejected') console.error('[cron]', result.reason)
  },
}
export default worker
