import { enforceRateLimit } from "@/lib/server-api"
import { parseExpenseMessage, readExpenseLine, type ParseResult } from "@/lib/expense-message"
import {
  readUpdate,
  accountKeyboard,
  formatRegistered,
  formatHelp,
  type IncomingUpdate,
} from "@/lib/telegram"
import { callTelegram, sendMessage, editMessage, allowedChatId as configuredChatId } from "@/lib/telegram-api"
import { isQuestion } from "@/lib/anotar"
import { answerBalance, answerMovements, readQuestion } from "@/lib/bot-questions"
import { connect, readTransactions, registerExpense, type BotClient } from "@/lib/bot-session"
import { readMailChoice } from "@/lib/mail-movements"
import { handleMailChoice } from "@/lib/mail-session"
import { readTxChoice, txKeyboard } from "@/lib/tx-actions"
import { handleTxChoice } from "@/lib/tx-session"
import type { Account } from "@/lib/finance-data"

/**
 * Webhook del bot de Telegram. Registra gastos, los corrige y contesta cuánto llevás.
 *
 * Tres cosas que explican la forma del archivo:
 *
 *  1. **Siempre contesta 200.** Telegram reintenta los updates que no reciben
 *     un 2xx, y un reintento volvería a registrar el mismo gasto. Los errores
 *     se le cuentan al usuario por mensaje, nunca por código de estado.
 *  2. **Escribe como vos, no como root.** La sesión vive en `bot-session.ts`,
 *     compartida con el atajo de Wallet, y usa el mismo `create_transaction`
 *     que la web.
 *  3. **No guarda estado.** Cuando la cuenta es ambigua responde citando el
 *     mensaje original, y el tap del botón lo trae de vuelta (ver `telegram.ts`).
 *     Los pagos de Wallet sin cuenta clara usan el mismo mecanismo.
 */

type Client = BotClient

async function register(supabase: Client, account: Account, amount: number, note: string) {
  const result = await registerExpense(supabase, account, amount, note)
  // Los mensajes del RPC ya vienen escritos en castellano y para leer
  // ("Saldo insuficiente en X: te faltan Y"), así que los pasamos tal cual.
  if (!result.ok) return { text: `❌ No pude registrarlo.\n\n${result.error}`, extra: {} }
  return {
    text: formatRegistered({ amount, account, category: result.category, note, balance: result.balance }),
    extra: result.transactionId ? { reply_markup: txKeyboard(result.transactionId, "expense") } : {},
  }
}

// ---------------------------------------------------------------------------
// Orquestación
// ---------------------------------------------------------------------------

/** Monto y nota de cualquier parseo que haya llegado a leer el monto. */
function amountAndNote(parsed: ParseResult): { amount: number; note: string } | null {
  switch (parsed.status) {
    case "ok":
    case "no-account":
    case "ambiguous-account":
      return { amount: parsed.amount, note: parsed.note }
    default:
      return null
  }
}

/** El usuario tocó uno de los botones de cuenta. */
async function handleChoice(supabase: Client, incoming: IncomingUpdate, accounts: Account[]) {
  const { chatId, chosenAccountId, callbackQueryId, keyboardMessageId } = incoming

  // Primero le sacamos el reloj de arena al botón, después trabajamos.
  if (callbackQueryId) await callTelegram("answerCallbackQuery", { callback_query_id: callbackQueryId })

  const account = accounts.find((a) => a.id === chosenAccountId)
  // Las líneas que arma la app (pagos de Wallet) se leen con su propio
  // formato, para que el comercio no pierda palabras que parecen cuentas.
  const draft =
    readExpenseLine(incoming.text) ?? amountAndNote(parseExpenseMessage(incoming.text, accounts))

  if (!account || !draft) {
    const text = !account
      ? "❌ Esa cuenta ya no existe. Mandame el gasto de nuevo."
      : "❌ Se me perdió el monto del mensaje original. Mandámelo de nuevo."
    if (keyboardMessageId) await editMessage(chatId, keyboardMessageId, text)
    else await sendMessage(chatId, text)
    return
  }

  // Reemplazamos el teclado antes de escribir: si el registro tarda, que no
  // quede un botón tentando a un segundo tap que cargaría el gasto dos veces.
  if (keyboardMessageId) await editMessage(chatId, keyboardMessageId, "⏳ Registrando…")

  const result = await register(supabase, account, draft.amount, draft.note)
  if (keyboardMessageId) await editMessage(chatId, keyboardMessageId, result.text, result.extra)
  else await sendMessage(chatId, result.text, result.extra)
}

/** Llegó un mensaje de texto. */
async function handleText(supabase: Client, incoming: IncomingUpdate, accounts: Account[]) {
  const { chatId, replyToMessageId } = incoming

  // Primero la pregunta: "cuánto gasté en 2025" tiene un número y se leería como gasto.
  if (isQuestion(incoming.text)) {
    const question = readQuestion(incoming.text, new Date())
    await sendMessage(
      chatId,
      question.kind === "balance"
        ? answerBalance(accounts)
        : answerMovements(question, await readTransactions(supabase, question.range.from))
    )
    return
  }

  const parsed = parseExpenseMessage(incoming.text, accounts)

  // Citamos el mensaje del usuario: es lo que después permite reconstruir el
  // gasto cuando toca un botón, sin guardar nada de nuestro lado.
  const quote = replyToMessageId ? { reply_to_message_id: replyToMessageId } : {}

  switch (parsed.status) {
    case "empty":
    case "no-amount":
      await sendMessage(chatId, formatHelp(), quote)
      return

    case "invalid-amount":
      await sendMessage(chatId, `❌ No entiendo el monto “${parsed.raw}”.\n\n${formatHelp()}`, quote)
      return

    case "no-account":
      if (accounts.length === 0) {
        await sendMessage(chatId, "❌ No tenés ninguna cuenta cargada todavía.", quote)
        return
      }
      await sendMessage(chatId, "¿Con qué cuenta?", {
        ...quote,
        reply_markup: accountKeyboard(accounts),
      })
      return

    case "ambiguous-account":
      await sendMessage(chatId, "Hay más de una que encaja. ¿Cuál?", {
        ...quote,
        reply_markup: accountKeyboard(parsed.candidates),
      })
      return

    case "ok": {
      const result = await register(supabase, parsed.account, parsed.amount, parsed.note)
      await sendMessage(chatId, result.text, { ...quote, ...result.extra })
      return
    }
  }
}

export async function POST(request: Request) {
  const webhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET
  const allowedChatId = configuredChatId()

  // Telegram manda el secreto que le dimos en setWebhook. Sin esto la ruta es
  // un endpoint público que escribe en la base.
  if (!webhookSecret || request.headers.get("x-telegram-bot-api-secret-token") !== webhookSecret) {
    return new Response("forbidden", { status: 403 })
  }

  // Tope grueso contra un bucle. Va por dirección, que acá es siempre la de
  // Telegram, así que no separa usuarios: sólo pone un techo al total.
  const limited = enforceRateLimit(request, "telegram", 60)
  if (limited) return limited

  const body = await request.json().catch(() => null)
  const incoming = readUpdate(body)
  if (!incoming) return new Response("ok")

  // El bot es de una sola persona. Cualquiera puede encontrarlo y escribirle;
  // sólo este chat puede tocar la base, y al resto no le contestamos nada.
  if (!allowedChatId || String(incoming.chatId) !== allowedChatId) {
    console.warn(`[telegram] mensaje ignorado del chat ${incoming.chatId}`)
    return new Response("ok")
  }

  try {
    const session = await connect()
    if (!session) {
      await sendMessage(incoming.chatId, "❌ No me puedo conectar a tu cuenta. Revisá la configuración del bot.")
      return new Response("ok")
    }
    const { supabase, accounts } = session

    if (incoming.mailCallback) {
      if (incoming.callbackQueryId) {
        await callTelegram("answerCallbackQuery", { callback_query_id: incoming.callbackQueryId })
      }
      const choice = readMailChoice(incoming.mailCallback)
      if (choice) {
        await handleMailChoice(supabase, accounts, incoming.chatId, incoming.keyboardMessageId, choice)
      }
    } else if (incoming.txCallback) {
      if (incoming.callbackQueryId) {
        await callTelegram("answerCallbackQuery", { callback_query_id: incoming.callbackQueryId })
      }
      const choice = readTxChoice(incoming.txCallback)
      if (choice && incoming.keyboardMessageId) {
        await handleTxChoice(supabase, accounts, incoming.chatId, incoming.keyboardMessageId, choice)
      }
    } else if (incoming.chosenAccountId) await handleChoice(supabase, incoming, accounts)
    else await handleText(supabase, incoming, accounts)
  } catch (error) {
    console.error("[telegram] el update falló:", error)
    await sendMessage(incoming.chatId, incoming.txCallback
      ? "❌ Algo se rompió de mi lado. Fijate en la app cómo quedó ese movimiento."
      : "❌ Algo se rompió de mi lado. El gasto no quedó registrado.")
  }

  // Siempre 200: un reintento de Telegram registraría el gasto dos veces.
  return new Response("ok")
}
