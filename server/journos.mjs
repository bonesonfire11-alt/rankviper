// server/journos.mjs — journalist-query monitoring.
// SourceBottle / Featured / Qwoted / JournoLink send query digests to the
// catch-all inbox. We scan recent mail, extract queries, match them to each
// live order's kit keywords, and drop matches onto the customer's dashboard
// as alerts. Real earned-media pipeline — no spam.
import { ImapFlow } from 'imapflow';
import { q, one } from './db.mjs';

// senders that publish expert-source query digests
const SOURCES = [
  { re: /sourcebottle\.com/i, name: 'SourceBottle' },
  { re: /featured\.com|terkel/i, name: 'Featured' },
  { re: /qwoted\.com/i, name: 'Qwoted' },
  { re: /journolink|response?source/i, name: 'JournoLink' },
  { re: /help.?a.?reporter|haro/i, name: 'HARO' },
];
const QUERY_HINT = /(seeking|looking for|request for|expert|source request|query|deadline|call for)/i;

function configured() {
  return !!(process.env.DL_IMAP_HOST && process.env.DL_IMAP_USER && process.env.DL_IMAP_PASS);
}

// Pull query digests from the last N days. Returns [{source,subject,queries[],from,date}]
export async function scanDigests({ days = 3 } = {}) {
  if (!configured()) return [];
  const client = new ImapFlow({
    host: process.env.DL_IMAP_HOST, port: +(process.env.DL_IMAP_PORT || 993),
    secure: process.env.DL_IMAP_SECURE !== 'false',
    auth: { user: process.env.DL_IMAP_USER, pass: process.env.DL_IMAP_PASS }, logger: false,
  });
  await client.connect();
  const digests = [];
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const since = new Date(Date.now() - days * 864e5);
      for await (const msg of client.fetch({ seen: false, since }, { envelope: true, source: true })) {
        const from = msg.envelope.from?.[0]?.address || '';
        const src = SOURCES.find(s => s.re.test(from) || s.re.test(msg.envelope.subject || ''));
        if (!src) continue;
        const body = msg.source.toString();
        // extract query lines — digests list each query as a short headline-ish line
        const queries = body.split(/\r?\n/)
          .map(l => l.replace(/<[^>]+>/g, ' ').replace(/=\r?\n/g, '').replace(/\s+/g, ' ').trim())
          .filter(l => l.length > 30 && l.length < 300 && QUERY_HINT.test(l))
          .slice(0, 20);
        digests.push({ source: src.name, subject: msg.envelope.subject || '', from, date: msg.envelope.date, queries });
      }
    } finally { lock.release(); }
  } finally { await client.logout().catch(() => {}); }
  return digests;
}

// Match digests against each order's kit keywords → dashboard alerts.
// Called by worker maintenance — cheap, runs at most once per cycle.
export async function journoPass() {
  const digests = await scanDigests().catch(() => []);
  if (!digests.length) return 0;
  const orders = await q(
    `SELECT o.id, s.kit FROM orders o JOIN sites s ON s.id=o.site_id
     WHERE o.status IN ('running','done') AND s.kit IS NOT NULL
       AND (s.monitor_until > now() OR o.created_at > now() - interval '30 days')`);
  let flagged = 0;
  for (const { id: orderId, kit } of orders) {
    const kws = [...(kit?.keywords || []), ...(kit?.categories || [])].map(k => k.toLowerCase()).filter(k => k.length > 3);
    if (!kws.length) continue;
    for (const d of digests) {
      for (const query of d.queries || []) {
        const hits = kws.filter(k => query.toLowerCase().includes(k));
        if (!hits.length) continue;
        // don't re-alert the same query for the same order
        const msg = `PR opportunity (${d.source}): "${query.slice(0, 140)}" — matches your niche (${hits.slice(0, 3).join(', ')}). Digest: "${d.subject.slice(0, 60)}"`;
        const exists = await one(`SELECT 1 FROM alerts WHERE order_id=$1 AND message=$2`, [orderId, msg]);
        if (exists) continue;
        await q(`INSERT INTO alerts (order_id, level, message) VALUES ($1,'info',$2)`, [orderId, msg]);
        flagged++;
      }
    }
  }
  return flagged;
}
