// Telegram: plain reports, proposals with Approve / Reject buttons, and removing buttons once answered.
// The bot token comes only from the TELEGRAM_BOT_TOKEN secret and is never printed.
const cfg = () => ({ token: (process.env.TELEGRAM_BOT_TOKEN || "").trim(), chat: (process.env.TELEGRAM_CHAT_ID || "").trim() });

export async function tg(method, body) {
  const { token } = cfg();
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
  if (!j.ok) throw new Error(`Telegram ${method}: ${j.description}`);
  return j.result;
}

// Returns the message id (needed to remove buttons later), or null when Telegram is not configured.
export async function sendTelegram(text, { buttons } = {}) {
  const { token, chat } = cfg();
  if (!token || !chat) { console.log("Telegram: not configured yet"); return null; }
  const body = { chat_id: chat, text: String(text).slice(0, 4000) };
  if (buttons) body.reply_markup = { inline_keyboard: buttons };
  const r = await tg("sendMessage", body);
  return r?.message_id ?? null;
}

export async function removeButtons(messageId) {
  const { token, chat } = cfg();
  if (!token || !chat || !messageId) return;
  try { await tg("editMessageReplyMarkup", { chat_id: chat, message_id: messageId, reply_markup: { inline_keyboard: [] } }); } catch {}
}

export const approveButtons = (id) => [[{ text: "✅ Approve", callback_data: `ap|${id}` }, { text: "❌ Reject", callback_data: `rj|${id}` }]];
