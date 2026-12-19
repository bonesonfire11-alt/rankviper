// server/seqmail.mjs — post-purchase email sequence. Runs inside the worker
// maintenance loop; order_emails PK (order_id,kind) makes every send idempotent.
import { q } from './db.mjs';
import { sendNextStepsEmail, sendProgressEmail, sendReportReadyEmail, sendCheckoutRecoveryEmail,
  sendNurture1Email, sendNurture2Email, sendNurture3Email, sendReviewAskEmail } from './mail.mjs';

// windows in days-since-order-created — order is created at checkout, so
// created_at ≈ paid time for our purposes.
const STAGES = [
  { kind: 'd1',  min: 1,  max: 3,
    send: r => sendNextStepsEmail({ email: r.email, publicId: r.public_id }) },
  { kind: 'd3',  min: 3,  max: 5,
    send: r => sendProgressEmail({ email: r.email, publicId: r.public_id, live: r.live, total: r.total }) },
  // review ask — only once the customer has proof to react to (live>0);
  // 'when' skips silently rather than recording the kind, so a zero-live
  // order can still qualify later inside the window.
  { kind: 'review', min: 12, max: 45, when: r => r.live > 0,
    send: r => sendReviewAskEmail({ email: r.email, publicId: r.public_id, live: r.live }) },
  { kind: 'd30', min: 30, max: 32,
    send: r => sendReportReadyEmail({ email: r.email, publicId: r.public_id, live: r.live }) },
];

export async function emailSweep() {
  let sent = 0;
  for (const st of STAGES) {
    const rows = await q(
      `SELECT o.id, o.public_id, c.email,
              (SELECT count(*) FROM submissions s WHERE s.order_id=o.id)::int AS total,
              (SELECT count(*) FROM submissions s WHERE s.order_id=o.id AND s.status='live')::int AS live
       FROM orders o JOIN customers c ON c.id = o.customer_id
       WHERE o.paid AND o.status <> 'pending_payment'
         AND o.created_at > now() - ($2 || ' days')::interval
         AND o.created_at < now() - ($1 || ' days')::interval
         AND NOT EXISTS (SELECT 1 FROM order_emails e WHERE e.order_id=o.id AND e.kind=$3)`,
      [st.min, st.max, st.kind]);
    for (const r of rows) {
      try {
        if (st.when && !st.when(r)) continue;
        await st.send(r);
        await q(`INSERT INTO order_emails (order_id, kind) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [r.id, st.kind]);
        sent++;
      } catch (e) { console.error(`[seq] ${r.public_id} ${st.kind}:`, e.message); }
    }
  }
  // lead nurture: free-audit customers who never bought get a 3-touch drip
  // (day 1/4/9) on the free order — the paid STAGES never reach them since
  // they have no paid order.
  const LEADS = [
    { kind: 'n1', min: 1, max: 4, send: r => sendNurture1Email({ email: r.email, url: r.url, publicId: r.public_id }) },
    { kind: 'n2', min: 4, max: 8, send: r => sendNurture2Email({ email: r.email, url: r.url, publicId: r.public_id }) },
    { kind: 'n3', min: 9, max: 14, send: r => sendNurture3Email({ email: r.email, url: r.url, publicId: r.public_id }) },
  ];
  for (const st of LEADS) {
    const rows = await q(
      `SELECT o.id, o.public_id, c.email, s.url FROM orders o
         JOIN customers c ON c.id=o.customer_id JOIN sites s ON s.id=o.site_id
       WHERE o.sku='free'
         AND o.created_at > now() - ($2 || ' days')::interval
         AND o.created_at < now() - ($1 || ' days')::interval
         AND NOT EXISTS (SELECT 1 FROM order_emails e WHERE e.order_id=o.id AND e.kind=$3)
         AND NOT EXISTS (SELECT 1 FROM orders o2 WHERE o2.customer_id=o.customer_id AND o2.paid AND o2.sku<>'free')`,
      [st.min, st.max, st.kind]);
    for (const r of rows) {
      try {
        await st.send(r);
        await q(`INSERT INTO order_emails (order_id, kind) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [r.id, st.kind]);
        sent++;
      } catch (e) { console.error(`[seq] ${r.public_id} ${st.kind}:`, e.message); }
    }
  }
  // abandoned-checkout recovery: one nudge, 1–7 days after the session
  // expired. The dashboard's "Restart checkout" button mints a live session.
  const lapsed = await q(
    `SELECT o.id, o.public_id, o.sku, c.email FROM orders o JOIN customers c ON c.id=o.customer_id
     WHERE o.status='expired'
       AND o.created_at > now() - interval '7 days' AND o.created_at < now() - interval '1 day'
       AND NOT EXISTS (SELECT 1 FROM order_emails e WHERE e.order_id=o.id AND e.kind='recover')`);
  for (const r of lapsed) {
    try {
      await sendCheckoutRecoveryEmail({ email: r.email, publicId: r.public_id, sku: r.sku });
      await q(`INSERT INTO order_emails (order_id, kind) VALUES ($1,'recover') ON CONFLICT DO NOTHING`, [r.id]);
      sent++;
    } catch (e) { console.error(`[seq] ${r.public_id} recover:`, e.message); }
  }
  return sent;
}
