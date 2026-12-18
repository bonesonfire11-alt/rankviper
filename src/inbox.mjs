// inbox.mjs — read verification emails and auto-click confirm links.
// Uses IMAP (imapflow). Configure via env:
//   DL_IMAP_HOST, DL_IMAP_PORT (default 993), DL_IMAP_USER, DL_IMAP_PASS
// Works with Gmail (app password), Zoho, Fastmail, cPanel webmail, etc.
//
// For a product run: point a catch-all mailbox here, e.g.
//   signup@launchyourdir.com  (catch-all)  → every directory gets
//   signup+<dir>-<customer>@launchyourdir.com — all land in one box.
import { ImapFlow } from 'imapflow';

const CONFIRM_RE = /https?:\/\/[^\s"'<>)\]]+(verify|confirm|activate|validation|token|email-confirm|confirm-email|registration|auth|set-?password|finish|complete)[^\s"'<>)\]]*/gi;
const MAIL_RE = /(verify|confirm|activat|validat|welcome|account|sign ?up|registration|listing|profile|complete|finish|password)/i;

export function inboxConfigured() {
  return !!(process.env.DL_IMAP_HOST && process.env.DL_IMAP_USER && process.env.DL_IMAP_PASS);
}

async function connect() {
  const client = new ImapFlow({
    host: process.env.DL_IMAP_HOST,
    port: +(process.env.DL_IMAP_PORT || 993),
    secure: process.env.DL_IMAP_SECURE !== 'false',
    auth: { user: process.env.DL_IMAP_USER, pass: process.env.DL_IMAP_PASS },
    logger: false,
  });
  await client.connect();
  return client;
}

// Scan recent mail (default last 2 days) for messages sent TO `toAddr`,
// return verification links found in their bodies.
export async function findConfirmationLinks(toAddr, { days = 2, mailbox = 'INBOX' } = {}) {
  if (!inboxConfigured()) throw new Error('IMAP not configured — set DL_IMAP_* env vars');
  const client = await connect();
  const found = [];
  try {
    const lock = await client.getMailboxLock(mailbox);
    try {
      const since = new Date(Date.now() - days * 864e5);
      // NB: no seen-filter — IMAP fetches and the user reading mail in Zoho
      // both mark messages \Seen, which would make links invisible. markSeen
      // keeps our own scans from consuming unread state.
      for await (const msg of client.fetch({ since }, { envelope: true, source: true }, { markSeen: false })) {
        const to = (msg.envelope.to || []).map(a => a.address?.toLowerCase());
        const toList = to.join(',');
        const target = toAddr.toLowerCase();
        // match exact or plus-tagged variant of the address
        const [local, domain] = target.split('@');
        const hit = to.some(a => a === target) ||
          (toList.includes(`@${domain}`) && toList.includes(local.split('+')[0]));
        if (!hit) continue;
        const subject = msg.envelope.subject || '';
        const body = msg.source.toString();
        if (!MAIL_RE.test(subject + ' ' + body.slice(0, 2000))) continue;
        const links = body.match(CONFIRM_RE) || [];
        // decode quoted-printable soft breaks in long URLs
        const clean = links.map(l => l.replace(/=\r?\n/g, '').replace(/=3D/g, '=').replace(/&amp;/g, '&').replace(/[.,;:!?'")\]]+$/, ''));
        found.push({ subject, from: msg.envelope.from?.[0]?.address, date: msg.envelope.date, links: clean });
      }
    } finally { lock.release(); }
  } finally {
    await client.logout().catch(() => {});
  }
  return found;
}

// Filter confirmation links to the directory that owns them. The sender
// domain proves ownership — the link itself may route through an ESP
// redirect domain (sendgrid, mailgun, ...), so link-host matching alone
// misses real confirmations.
export function linksForDomain(mails, domain) {
  const dom = (domain || '').toLowerCase().replace(/^www\./, '');
  const out = [];
  for (const m of mails || []) {
    let senderOk = false;
    try {
      const fromHost = (m.from || '').split('@')[1]?.toLowerCase().replace(/^www\./, '');
      senderOk = fromHost === dom || !!fromHost?.endsWith('.' + dom);
    } catch { /* skip */ }
    for (const l of m.links || []) {
      try {
        const host = new URL(l).hostname.toLowerCase().replace(/^www\./, '');
        if (host === dom || host.endsWith('.' + dom) || senderOk) out.push(l);
      } catch { /* unparseable link — skip */ }
    }
  }
  return out;
}

// Some directories email a numeric OTP/verification code instead of a link.
// Scan recent mail TO `toAddr`, return the newest plausible code.
const OTP_CTX_RE = /(code|verification|verify|otp|pin|confirm|activation)/i;
export async function findOtpCode(toAddr, { minutes = 15, mailbox = 'INBOX' } = {}) {
  if (!inboxConfigured()) return null;
  const client = await connect();
  let found = null;
  try {
    const lock = await client.getMailboxLock(mailbox);
    try {
      const since = new Date(Date.now() - minutes * 60e3);
      for await (const msg of client.fetch({ since }, { envelope: true, source: true }, { markSeen: false })) {
        const to = (msg.envelope.to || []).map(a => a.address?.toLowerCase());
        const target = toAddr.toLowerCase();
        const [local, domain] = target.split('@');
        const toList = to.join(',');
        const hit = to.some(a => a === target) ||
          (toList.includes(`@${domain}`) && toList.includes(local.split('+')[0]));
        if (!hit) continue;
        const text = (msg.envelope.subject || '') + ' ' + msg.source.toString().slice(0, 6000);
        if (!OTP_CTX_RE.test(text)) continue;
        // 4-8 digit codes — take the one closest to "code"-ish context
        const codes = [...text.matchAll(/\b(\d{4,8})\b/g)].map(m => m[1]);
        if (codes.length) found = { code: codes[0], subject: msg.envelope.subject, date: msg.envelope.date };
      }
    } finally { lock.release(); }
  } finally { await client.logout().catch(() => {}); }
  return found;
}

// Click the first plausible confirmation link via plain fetch (most
// verification links are GET endpoints that confirm on load).
export async function clickConfirmation(url) {
  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' },
    signal: AbortSignal.timeout(30000),
  });
  return { status: res.status, finalUrl: res.url };
}
