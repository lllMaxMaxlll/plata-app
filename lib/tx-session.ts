import type { BotClient } from "@/lib/bot-session"
import { accountLabel, type Account } from "@/lib/finance-data"
import { askMovement, toMovement } from "@/lib/mail-session"
import { toTransaction } from "@/lib/supabase/mappers"
import { callTelegram } from "@/lib/telegram-api"
import { categoryKeyboard, describeTx, txKeyboard, undoKeyboard, type TxChoice } from "@/lib/tx-actions"

/** Un toque en los botones de un movimiento ya registrado. */
export async function handleTxChoice(
  supabase: BotClient,
  accounts: Account[],
  chatId: number,
  messageId: number,
  choice: TxChoice
): Promise<void> {
  const show = (text: string, keyboard?: unknown) =>
    callTelegram("editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text,
      ...(keyboard ? { reply_markup: keyboard } : {}),
    })

  const { data: row, error } = await supabase.from("transactions").select("*").eq("id", choice.id).maybeSingle()
  if (error) throw new Error(error.message)
  if (!row) {
    await show("Ese movimiento ya no está.")
    return
  }
  const tx = toTransaction(row)
  const describe = (t = tx) => describeTx(t, (id) => accountLabel(accounts.find((a) => a.id === id)))

  switch (choice.action) {
    case "back":
      await show(describe(), txKeyboard(tx.id, tx.type))
      return

    case "ask":
      await show(`${describe()}\n\n¿Lo borro?`, undoKeyboard(tx.id))
      return

    case "cats": {
      const { data, error: failed } = await supabase
        .from("categories").select("name").eq("type", tx.type === "income" ? "income" : "expense").order("name")
      if (failed) throw new Error(failed.message)
      await show(`${describe()}\n\n¿En qué categoría va?`, categoryKeyboard(tx.id, (data ?? []).map((c) => c.name)))
      return
    }

    case "c": {
      const { error: failed } = await supabase
        .from("transactions").update({ category: choice.category }).eq("id", tx.id)
      if (failed) throw new Error(failed.message)
      await show(describe({ ...tx, category: choice.category }), txKeyboard(tx.id, tx.type))
      return
    }

    case "undo": {
      // Antes de borrar: después el vínculo con el correo queda en null.
      const { data: mail, error: mailError } = await supabase
        .from("mail_movements").select("*").eq("transaction_id", tx.id).maybeSingle()
      if (mailError) throw new Error(mailError.message)

      const { error: failed } = await supabase.from("transactions").delete().eq("id", tx.id)
      if (failed) throw new Error(failed.message)
      await show(`↩️ Borrado: ${describe().replace("✅ ", "")}`)

      // Si vino de un correo, el movimiento existió: vuelve a preguntar qué fue.
      if (mail) {
        const { error: reopened } = await supabase
          .from("mail_movements").update({ status: "pending", asked_at: null }).eq("id", mail.id)
        if (reopened) throw new Error(reopened.message)
        await askMovement(supabase, toMovement({ ...mail, status: "pending" }), accounts, "Lo borré. ¿Qué era?")
      }
    }
  }
}
