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
// Telegram allows about 4000 characters per message: longer text is split at line breaks and sent in parts.
export function splitText(text, max = 3900) {
  const parts = [];
  let cur = "";
  for (const line of String(text).split("\n")) {
    for (let piece = line; ; ) {
      const room = max - (cur ? cur.length + 1 : 0);
      if (piece.length <= room) { cur = cur ? `${cur}\n${piece}` : piece; break; }
      if (cur) { parts.push(cur); cur = ""; continue; }
      parts.push(piece.slice(0, max)); piece = piece.slice(max);
      if (!piece) break;
    }
  }
  if (cur || !parts.length) parts.push(cur);
  return parts;
}
export async function sendTelegram(text, { buttons } = {}) {
  const { token, chat } = cfg();
  if (!token || !chat) { console.log("Telegram: not configured yet"); return null; }
  const parts = splitText(text);
  let id = null;
  for (let i = 0; i < parts.length; i++) {
    const body = { chat_id: chat, text: parts[i] };
    if (buttons && i === parts.length - 1) body.reply_markup = { inline_keyboard: buttons }; // buttons on the last part
    id = (await tg("sendMessage", body))?.message_id ?? null;
  }
  return id;
}

export async function removeButtons(messageId) {
  const { token, chat } = cfg();
  if (!token || !chat || !messageId) return;
  try { await tg("editMessageReplyMarkup", { chat_id: chat, message_id: messageId, reply_markup: { inline_keyboard: [] } }); } catch {}
}

export const approveButtons = (id) => [[{ text: "✅ Approve", callback_data: `ap|${id}` }, { text: "❌ Reject", callback_data: `rj|${id}` }]];
