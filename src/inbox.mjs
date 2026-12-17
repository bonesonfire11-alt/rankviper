// inbox.mjs — read verification emails and auto-click confirm links.
// Uses IMAP (imapflow). Configure via env:
//   DL_IMAP_HOST, DL_IMAP_PORT (default 993), DL_IMAP_USER, DL_IMAP_PASS
// Works with Gmail (app password), Zoho, Fastmail, cPanel webmail, etc.
//
// For a product run: point a catch-all mailbox here, e.g.
//   signup@launchyourdir.com  (catch-all)  → every directory gets
//   signup+<dir>-<customer>@launchyourdir.com — all land in one box.
import { ImapFlow } from 'imapflow';

const CONFIRM_RE = /https?:\/\/[^\s"'<>)\]]+(verify|confirm|activate|validation|token|email-confirm|confirm-email|registration|auth)[^\s"'<>)\]]*/gi;
const MAIL_RE = /(verify|confirm|activat|validat|welcome|account|sign ?up|registration)/i;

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
      for await (const msg of client.fetch({ seen: false, since }, { envelope: true, source: true })) {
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
