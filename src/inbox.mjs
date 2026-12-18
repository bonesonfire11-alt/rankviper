// inbox.mjs — read verification emails: confirmation links + emailed codes.
// Uses IMAP (imapflow). Configure via env:
//   DL_IMAP_HOST, DL_IMAP_PORT (default 993), DL_IMAP_USER, DL_IMAP_PASS
// The signup domain is a catch-all, so every per-directory address
// (info-<site>-<dir>-<hash>@…) lands in this one mailbox.
import { ImapFlow } from 'imapflow';

const LINK_WORDS = /verif|confirm|activat|validat|token|registration|set-?password|finish|complete|magic|sign-?in|log-?in|welcome|get.?started|click here/i;
const LINK_SKIP = /unsubscribe|preferences|opt-?out|privacy|terms|facebook\.com|twitter\.com|x\.com\/|linkedin\.com|instagram\.com|youtube\.com|mailto:|\.(png|jpe?g|gif|css|svg|ico)(\?|$)/i;
const MAIL_RE = /(verify|confirm|activat|validat|welcome|account|sign ?up|registration|listing|profile|complete|finish|password|code)/i;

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

// Minimal MIME walk: split multiparts, undo base64 / quoted-printable, so
// links and codes are read from the real message text — matching on the raw
// source breaks long URLs at soft line breaks and reads digits out of headers.
function mimeParts(raw, out = []) {
  const m = raw.match(/\r?\n\r?\n/);
  const head = (m ? raw.slice(0, m.index) : raw).replace(/\r?\n[ \t]+/g, ' ');
  const body = m ? raw.slice(m.index + m[0].length) : '';
  const ctype = (head.match(/^content-type:\s*([^;\r\n]+)/im)?.[1] || 'text/plain').toLowerCase().trim();
  const boundary = head.match(/boundary="?([^";\r\n]+)"?/i)?.[1];
  if (ctype.startsWith('multipart/') && boundary) {
    for (const seg of body.split('--' + boundary).slice(1)) {
      if (seg.startsWith('--')) break;
      mimeParts(seg.replace(/^\r?\n/, ''), out);
    }
    return out;
  }
  const enc = (head.match(/^content-transfer-encoding:\s*(\S+)/im)?.[1] || '').toLowerCase();
  let buf;
  if (enc === 'base64') buf = Buffer.from(body.replace(/\s+/g, ''), 'base64');
  else if (enc === 'quoted-printable') buf = Buffer.from(body.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16))), 'latin1');
  else buf = Buffer.from(body, 'latin1');
  out.push({ ctype, text: buf.toString('utf8') });
  return out;
}

const unent = s => s.replace(/&amp;/g, '&').replace(/&#x3D;/gi, '=').replace(/&#61;/g, '=').replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ');
const strip = html => unent(html.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

// Decode one raw message → { text, links } with links ordered best-first.
function readMail(source) {
  const parts = mimeParts(source.toString('latin1'));
  const html = parts.filter(p => p.ctype === 'text/html').map(p => p.text).join('\n');
  const plain = parts.filter(p => p.ctype === 'text/plain').map(p => p.text).join('\n');
  const scored = new Map();
  const add = (url, label) => {
    url = unent(url).trim().replace(/[.,;:!?'")\]>]+$/, '');
    if (!/^https?:\/\//i.test(url) || LINK_SKIP.test(url)) return;
    let score = 0;
    if (LINK_WORDS.test(label || '')) score += 5;
    if (LINK_WORDS.test(url)) score += 3;
    if (/verif|confirm|activat/i.test((label || '') + ' ' + url)) score += 4;
    if (score > (scored.get(url) ?? 0)) scored.set(url, score);
  };
  for (const a of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) add(a[1], strip(a[2]));
  for (const u of plain.matchAll(/https?:\/\/[^\s<>"')\]]+/gi)) add(u[0], '');
  const links = [...scored.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]);
  return { text: plain.trim() ? plain.replace(/\s+/g, ' ') : strip(html), links };
}

// Recent messages addressed to `toAddr` (exact, or plus-tagged variant).
// EVERY folder is scanned, not just INBOX: mail hosts auto-file verification
// mail into Newsletter / Notification / Spam folders (Zoho does exactly this).
// No seen-filter and markSeen:false — scans must not depend on, or consume,
// the unread state (the mailbox is also read by people).
const SKIP_BOX = /^(sent|drafts?|trash|templates|snoozed|outbox|archive)$/i;
async function recentMail(toAddr, since) {
  if (!inboxConfigured()) throw new Error('IMAP not configured — set DL_IMAP_* env vars');
  const client = await connect();
  const out = [];
  try {
    const target = toAddr.toLowerCase();
    const [local, domain] = target.split('@');
    const boxes = (await client.list()).filter(b => !SKIP_BOX.test(b.name) && !/Sent|Drafts|Trash/.test(b.specialUse || '') && !(b.flags && [...b.flags].some(f => f.includes('Noselect'))));
    for (const box of boxes) {
      const lock = await client.getMailboxLock(box.path).catch(() => null);
      if (!lock) continue;
      try {
        // envelopes first (cheap) — bodies only for mail addressed to us
        const uids = [];
        for await (const msg of client.fetch({ since }, { envelope: true, internalDate: true, uid: true })) {
          const when = msg.internalDate || msg.envelope.date;
          if (when && new Date(when) < since) continue; // IMAP SINCE is day-granular
          const to = (msg.envelope.to || []).map(a => a.address?.toLowerCase());
          const toList = to.join(',');
          const hit = to.some(a => a === target) ||
            (target.includes('+') && toList.includes('@' + domain) && toList.includes(local.split('+')[0]));
          if (hit) uids.push(msg.uid);
        }
        if (!uids.length) continue;
        for await (const msg of client.fetch(uids.join(','), { envelope: true, source: true, internalDate: true }, { uid: true, markSeen: false })) {
          const m = readMail(msg.source);
          out.push({ subject: msg.envelope.subject || '', from: msg.envelope.from?.[0]?.address, date: msg.internalDate || msg.envelope.date, folder: box.path, ...m });
        }
      } catch { /* folder unreadable — skip */ } finally { lock.release(); }
    }
  } finally {
    await client.logout().catch(() => {});
  }
  return out.sort((a, b) => new Date(a.date) - new Date(b.date));
}

// Verification-type mails sent TO `toAddr` in the last `days`, oldest first,
// each with its candidate links (best first).
export async function findConfirmationLinks(toAddr, { days = 2, mailbox = 'INBOX' } = {}) {
  const mails = await recentMail(toAddr, new Date(Date.now() - days * 864e5));
  return mails.filter(m => m.links.length && MAIL_RE.test(m.subject + ' ' + m.text.slice(0, 2000)))
    .map(m => ({ subject: m.subject, from: m.from, date: m.date, links: m.links }));
}

// Filter confirmation links to the directory that owns them. The sender
// domain proves ownership — the link itself may route through an ESP redirect
// domain. trustAll: the address is unique to this directory, so every mail
// sent to it is this directory's.
export function linksForDomain(mails, domain, { trustAll = false } = {}) {
  const dom = (domain || '').toLowerCase().replace(/^www\./, '');
  const out = [];
  for (const m of mails || []) {
    const fromHost = (m.from || '').split('@')[1]?.toLowerCase().replace(/^www\./, '') || '';
    const senderOk = trustAll || fromHost === dom || fromHost.endsWith('.' + dom) || dom.endsWith('.' + fromHost);
    for (const l of m.links || []) {
      try {
        const host = new URL(l).hostname.toLowerCase().replace(/^www\./, '');
        if (senderOk || host === dom || host.endsWith('.' + dom)) out.push(l);
      } catch { /* unparseable link — skip */ }
    }
  }
  return out;
}

// Some directories email a numeric code instead of a link. Newest mail to
// `toAddr` whose TEXT presents a code — never digits from headers or URLs.
export async function findOtpCode(toAddr, { minutes = 15, mailbox = 'INBOX' } = {}) {
  if (!inboxConfigured()) return null;
  const mails = await recentMail(toAddr, new Date(Date.now() - minutes * 60e3)).catch(() => []);
  for (const m of mails.reverse()) {
    const text = (m.subject + ' . ' + m.text).replace(/https?:\/\/\S+/g, ' ');
    const hit = text.match(/(?<![#\w])(\d{4,8})(?![\w-])[^0-9]{0,30}?is your/i)
      || text.match(/(?:code|otp|pin|passcode)\b[^0-9#]{0,60}?(?<![#\w])(\d{4,8})(?![\w-])/i)
      || text.match(/\b(\d{4,8})\b[^0-9]{0,40}?(?:is your|verification code|one-time)/i);
    if (hit) return { code: hit[1].replace(/\D/g, ''), subject: m.subject, date: m.date };
  }
  return null;
}

// Open a confirmation link via plain fetch (no browser session).
export async function clickConfirmation(url) {
  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' },
    signal: AbortSignal.timeout(30000),
  });
  return { status: res.status, finalUrl: res.url };
}
