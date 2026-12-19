// server/seqmail.mjs — post-purchase email sequence. Runs inside the worker
// maintenance loop; order_emails PK (order_id,kind) makes every send idempotent.
import { q } from './db.mjs';
import { sendNextStepsEmail, sendProgressEmail, sendReportReadyEmail, sendCheckoutRecoveryEmail } from './mail.mjs';

// windows in days-since-order-created — order is created at checkout, so
// created_at ≈ paid time for our purposes.
const STAGES = [
  { kind: 'd1',  min: 1,  max: 3,
    send: r => sendNextStepsEmail({ email: r.email, publicId: r.public_id }) },
  { kind: 'd3',  min: 3,  max: 5,
    send: r => sendProgressEmail({ email: r.email, publicId: r.public_id, live: r.live, total: r.total }) },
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
