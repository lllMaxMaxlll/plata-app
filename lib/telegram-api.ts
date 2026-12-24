/**
 * Llamadas salientes a la API de Telegram. Nunca tiran: que no podamos avisar
 * no debería deshacer ni reintentar el registro de un gasto.
 */

/** ¿Están el token del bot y el chat al que se le puede escribir? */
export function telegramConfigured(): boolean {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_ALLOWED_CHAT_ID)
}

/** El único chat al que el bot le habla. */
export function allowedChatId(): string | undefined {
  return process.env.TELEGRAM_ALLOWED_CHAT_ID
}

/** Devuelve el `result` de Telegram, o null si no se pudo. */
export async function callTelegram(
  method: string,
  payload: Record<string, unknown>
): Promise<Record<string, unknown> | null> {
  const botToken = process.env.TELEGRAM_BOT_TOKEN
  if (!botToken) return null
  try {
    const response = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    })
    if (!response.ok) {
      console.error(`[telegram] ${method} respondió ${response.status}: ${await response.text()}`)
      return null
    }
    const data = (await response.json().catch(() => null)) as { result?: Record<string, unknown> } | null
    return data?.result ?? {}
  } catch (error) {
    console.error(`[telegram] ${method} falló:`, error)
    return null
  }
}

export function sendMessage(
  chatId: number | string,
  text: string,
  extra: Record<string, unknown> = {}
) {
  return callTelegram("sendMessage", { chat_id: chatId, text, ...extra })
}

export function editMessage(
  chatId: number,
  messageId: number,
  text: string,
  extra: Record<string, unknown> = {}
) {
  // Sin `reply_markup` los botones desaparecen, que es la idea: una vez
  // elegida la cuenta, el teclado no debería poder volver a tocarse.
  return callTelegram("editMessageText", { chat_id: chatId, message_id: messageId, text, ...extra })
}
