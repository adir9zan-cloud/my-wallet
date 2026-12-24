// Notifications to the wallet app on your iPhone (Web Push, the standard Apple supports for home-screen web apps).
// No library: the message is encrypted for your phone (RFC 8291) and signed with your private key (VAPID, RFC 8292).
// The private key is only in the VAPID_PRIVATE_KEY GitHub secret. Without it nobody can send to your phone,
// even though the public key and your phone's address are in the public repo.
import crypto from "node:crypto";
import fs from "node:fs";

const b64u = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64");
const hkdf = (salt, ikm, info, len) => Buffer.from(crypto.hkdfSync("sha256", ikm, salt, info, len));

export const SUBS = "push-subscription.json";
export const KEYFILE = "push-key.json";

// --- the encrypted body (aes128gcm) ---
export function encrypt(payload, sub, { salt = crypto.randomBytes(16), ecdh } = {}) {
  const uaPublic = unb64u(sub.keys.p256dh), auth = unb64u(sub.keys.auth);
  if (!ecdh) { ecdh = crypto.createECDH("prime256v1"); ecdh.generateKeys(); } // a fresh key for every message
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const ikm = hkdf(auth, shared, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32);
  const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
  const c = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const header = Buffer.alloc(21); salt.copy(header, 0); header.writeUInt32BE(4096, 16); header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, body]);
}

// --- the signature (VAPID): proves the message comes from the holder of your private key ---
export function vapidHeader(endpoint, publicKeyB64u, privateKeyB64u, subject = "mailto:wallet-bot@users.noreply.github.com", nowSec = Math.floor(Date.now() / 1000)) {
  const pub = unb64u(publicKeyB64u);
  const key = crypto.createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", d: privateKeyB64u, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) } });
  const head = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claims = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: nowSec + 12 * 3600, sub: subject }));
  const sig = crypto.sign("sha256", Buffer.from(`${head}.${claims}`), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${publicKeyB64u}`;
}

// A new key pair (run once on your PC by setup-push.ps1).
export function newKeys() {
  const e = crypto.createECDH("prime256v1"); e.generateKeys();
  return { publicKey: b64u(e.getPublicKey()), privateKey: b64u(e.getPrivateKey()) };
}

// Your phone's address, as the app sent it. Only https addresses with the two keys are accepted.
export function cleanSub(s) {
  if (!s || typeof s.endpoint !== "string" || !/^https:\/\/[^\s/]+\//.test(s.endpoint)) throw new Error("not a notification address");
  if (!(typeof s.keys?.p256dh === "string" && unb64u(s.keys.p256dh).length === 65 && typeof s.keys?.auth === "string" && unb64u(s.keys.auth).length === 16)) throw new Error("bad notification keys");
  return { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } };
}
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); // a file saved on Windows may start with a BOM
export const loadSubs = (file = SUBS) => { try { const j = readJson(file); return (Array.isArray(j) ? j : []).flatMap((s) => { try { return [cleanSub(s)]; } catch { return []; } }); } catch { return []; } };
export const saveSubs = (list, file = SUBS) => fs.writeFileSync(file, JSON.stringify(list.slice(-5), null, 2));
export const loadPublicKey = (file = KEYFILE) => { try { return readJson(file).publicKey || null; } catch { return null; } };

// Sends one notification to every registered phone. Returns {sent, gone}: gone = addresses the phone no longer uses.
export async function sendPush(note, { subs = loadSubs(), publicKey = loadPublicKey(), privateKey = (process.env.VAPID_PRIVATE_KEY || "").trim(), fetcher = fetch } = {}) {
  if (!subs.length || !publicKey || !privateKey) return { sent: 0, gone: [], skipped: true };
  const payload = JSON.stringify({ title: String(note.title || "Wallet").slice(0, 80), body: String(note.body || "").slice(0, 400), tag: note.tag || undefined, url: note.url || "./" });
  let sent = 0; const gone = [], errors = [];
  for (const s of subs) {
    try {
      const r = await fetcher(s.endpoint, { method: "POST", headers: { TTL: "3600", Urgency: "high", "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", Authorization: vapidHeader(s.endpoint, publicKey, privateKey) }, body: encrypt(payload, s), signal: AbortSignal.timeout(15000) });
      if (r.status === 404 || r.status === 410) gone.push(s.endpoint); else if (r.ok) sent++; else { errors.push(`HTTP ${r.status} from the notification service`); console.log(`push: HTTP ${r.status}`); }
    } catch (e) { errors.push(e.message); console.log(`push: ${e.message}`); }
  }
  return { sent, gone, errors };
}

// What happened in this run, as notifications: new buys, sells, proposals, and the daily loss limit.
export function notesFromRun(before, after, { halted } = {}) {
  const notes = [];
  const n0 = before.log.length;
  for (const x of after.log.slice(n0)) {
    const sh = x.side === "short";
    if (x.type === "buy") notes.push({ title: sh ? `🔻 Shorted ${x.symbol}` : `🟢 Bought ${x.symbol}`, body: `${x.qty} shares at $${x.price}${after.positions[x.symbol] ? ` · stop ${after.positions[x.symbol].stop} · target ${after.positions[x.symbol].target}` : ""}`, tag: `buy-${x.symbol}` });
    if (x.type === "sell") notes.push({ title: `${x.pnl >= 0 ? "✅" : "❌"} ${sh ? "Covered" : "Sold"} ${x.symbol} (${x.why})`, body: `${x.qty} shares at $${x.price} · ${x.pnl >= 0 ? "+" : ""}$${x.pnl}`, tag: `sell-${x.symbol}` });
  }
  for (const [sym, p] of Object.entries(after.proposals || {})) {
    if (before.proposals?.[sym]?.id === p.id) continue;
    notes.push({ title: `🟡 ${p.side === "short" ? "SHORT proposal" : "Trade proposal"}: ${sym}`, body: `${p.side === "short" ? "sell short " : ""}${p.qty} shares at ~$${p.entry} · stop ${p.stop} · target ${p.target}. Approve or reject in Telegram within 10 minutes.`, tag: `prop-${sym}` });
  }
  if (halted) notes.push({ title: "🛑 Daily loss limit reached", body: "Auto-trade is OFF. No new trades today.", tag: "halt" });
  return notes;
}

// Used by the workflows' failure step and by the listener: node push.mjs "title" "body"
if (process.argv[1] && process.argv[1].endsWith("push.mjs") && process.argv[2]) {
  sendPush({ title: process.argv[2], body: process.argv[3] || "" }).then((r) => console.log(`push: ${r.skipped ? "not set up" : `${r.sent} sent`}`)).catch((e) => console.log(`push: ${e.message}`));
}
