// Telegram: plain reports, proposals with Approve / Reject buttons, and removing buttons once answered.
// The bot token comes only from the TELEGRAM_BOT_TOKEN secret and is never printed.
const cfg = () => ({ token: (process.env.TELEGRAM_BOT_TOKEN || "").trim(), chat: (process.env.TELEGRAM_CHAT_ID || "").trim() });

// Retries a network failure, a timeout, Telegram's "too many requests" (429, waiting what it asks) and its 5xx errors.
// A refusal (400/401/403: bad chat, bad token, blocked bot) is not retried: it would only fail again.
export async function tg(method, body, { fetcher = fetch, tries = 3, waitMs = 1500, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const { token } = cfg();
  let last;
  for (let i = 0; i < tries; i++) {
    let res, j;
    try {
      res = await fetcher(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(method === "getUpdates" ? ((body?.timeout ?? 0) + 15) * 1000 : 20000),
      });
      j = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
    } catch (e) { last = new Error(`Telegram ${method}: ${e.name === "TimeoutError" ? "no answer in time" : e.message}`); if (i < tries - 1) await sleep(waitMs * (i + 1)); continue; }
    if (j.ok) return j.result;
    last = new Error(`Telegram ${method}: ${j.description || `HTTP ${res.status}`}`);
    const code = j.error_code ?? res.status;
    if (code !== 429 && !(code >= 500)) break;
    if (i < tries - 1) await sleep(Math.min(30, j.parameters?.retry_after ?? 0) * 1000 || waitMs * (i + 1));
  }
  throw last;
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
