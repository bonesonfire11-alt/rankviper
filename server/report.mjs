// server/report.mjs — monthly customer report: rankings-era metrics in one email.
// Compiles listings live count, AI visibility trend, articles published,
// site guard score → sends one consolidated email per customer per month.
import { q } from './db.mjs';

async function send({ to, subject, html }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) return false;
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.RESEND_FROM || 'RankViper <report@rankviper.com>', to: [to], subject, html }),
  });
  return r.ok;
}

const layout = (title, body) => `
  <div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;background:#faf8f3;padding:24px">
    <div style="font-family:Georgia,serif;font-size:20px">Rank<span style="color:#0e4f38;font-style:italic">Viper</span></div>
    <h2 style="font-family:Georgia,serif;font-weight:500;font-size:24px;margin:18px 0 8px">${title}</h2>
    ${body}
    <div style="margin-top:28px;font-size:11px;color:#98a29a">Monthly report for your RankViper subscription. Manage everything at <a href="https://rankviper.com/account">rankviper.com/account</a>.</div>
  </div>`;

const stat = (n, label) => `<td style="text-align:center;padding:10px"><div style="font-size:26px;font-weight:700;color:#0e4f38">${n}</div><div style="font-size:11px;color:#67726a">${label}</div></td>`;

// compile everything we know about one customer's month
export async function compileMonthlyReport(customerId) {
  const parts = {};

  // 1. directory listings status
  parts.listings = await q(
    `SELECT s.status, count(*)::int AS n FROM submissions s
       JOIN orders o ON o.id=s.order_id WHERE o.customer_id=$1
      GROUP BY s.status`, [customerId]);

  // 2. content sites: articles published this month + totals
  parts.articles = await q(
    `SELECT (count(*) FILTER (WHERE published_at > now() - interval '30 days'))::int AS this_month,
            count(*)::int AS total
       FROM content_articles a JOIN content_sites s ON s.id=a.site_id
      WHERE s.customer_id=$1 AND a.status='published'`, [customerId]);

  // 3. AI visibility trend
  parts.visibility = await q(
    `SELECT v.score, v.created_at FROM visibility_checks v
       JOIN content_sites s ON s.id=v.site_id
      WHERE s.customer_id=$1 ORDER BY v.created_at DESC LIMIT 8`, [customerId]);

  // 4. site guard latest score
  parts.guard = await q(
    `SELECT g.score, g.issues, g.run_at FROM siteguard_checks g
       JOIN content_sites s ON s.id=g.site_id
      WHERE s.customer_id=$1 ORDER BY g.run_at DESC LIMIT 1`, [customerId]);

  // 5. AI citation checks on orders (geo)
  parts.citations = await q(
    `SELECT g.named, g.total, g.day FROM geo_checks g JOIN orders o ON o.id=g.order_id
      WHERE o.customer_id=$1 ORDER BY g.created_at DESC LIMIT 2`, [customerId]);

  return parts;
}

export function renderMonthlyEmail(parts) {
  const live = parts.listings.find(l => l.status === 'live')?.n || 0;
  const pending = parts.listings.filter(l => ['submitted', 'pending_review', 'email_confirmed'].includes(l.status)).reduce((a, l) => a + l.n, 0);
  const arts = parts.articles[0] || { this_month: 0, total: 0 };
  const vis = parts.visibility[0]?.score;
  const visPrev = parts.visibility[1]?.score;
  const visDelta = vis != null && visPrev != null ? vis - visPrev : null;
  const guard = parts.guard[0];
  const geo = parts.citations[0];

  const rows = [];
  if (live || pending) rows.push(`<h3 style="font-size:15px;margin:20px 0 6px">Directory listings</h3>
    <table style="width:100%;background:#fff;border-radius:8px"><tr>${stat(live, 'live')}${stat(pending, 'in review')}</tr></table>`);
  if (arts.total) rows.push(`<h3 style="font-size:15px;margin:20px 0 6px">Content</h3>
    <table style="width:100%;background:#fff;border-radius:8px"><tr>${stat(arts.this_month, 'published this month')}${stat(arts.total, 'total articles')}</tr></table>`);
  if (vis != null) rows.push(`<h3 style="font-size:15px;margin:20px 0 6px">AI visibility</h3>
    <table style="width:100%;background:#fff;border-radius:8px"><tr>${stat(vis + '/100', 'AI visibility score')}${visDelta != null ? stat((visDelta >= 0 ? '+' : '') + visDelta, 'vs last check') : ''}</tr></table>
    <p style="font-size:12px;color:#67726a">History: ${parts.visibility.map(v => v.score).reverse().join(' → ')}</p>`);
  if (geo) rows.push(`<p style="font-size:13px;color:#3a463f;margin-top:16px">AI engines named your brand in <b>${geo.named} of ${geo.total}</b> probe questions${geo.day === 30 ? ' (day-30 vs baseline measurement)' : ''}.</p>`);
  if (guard) rows.push(`<h3 style="font-size:15px;margin:20px 0 6px">Site health</h3>
    <table style="width:100%;background:#fff;border-radius:8px"><tr>${stat(guard.score + '/100', 'site guard score')}</tr></table>
    ${guard.issues?.filter(i => i.sev === 'critical').length ? `<p style="font-size:13px;color:#b3541e">⚠ ${guard.issues.filter(i => i.sev === 'critical').length} critical issues found — sign in to see the fixes.</p>` : '<p style="font-size:13px;color:#3a463f">No critical issues. ✓</p>'}`);

  return rows.join('\n') || '<p style="font-size:14px">Your first month of data is being collected — full report next month.</p>';
}

// monthly sweep: customers with any activity who haven't been mailed in 25+ days
export async function monthlyReports() {
  const customers = await q(
    `SELECT DISTINCT c.id, c.email FROM customers c
      WHERE EXISTS (SELECT 1 FROM orders o WHERE o.customer_id=c.id)
         OR EXISTS (SELECT 1 FROM content_sites s WHERE s.customer_id=c.id)`);
  let sent = 0;
  for (const c of customers) {
    // crude cadence guard: skip if we lack a reports log — use visibility_checks as proxy table later.
    // store sends in a lightweight table
    await q(`CREATE TABLE IF NOT EXISTS report_sends (customer_id uuid, sent_at timestamptz DEFAULT now())`).catch(() => {});
    const recent = await q('SELECT 1 FROM report_sends WHERE customer_id=$1 AND sent_at > now() - interval \'25 days\' LIMIT 1', [c.id]).catch(() => []);
    if (recent.length) continue;
    const parts = await compileMonthlyReport(c.id);
    const body = renderMonthlyEmail(parts);
    const ok = await send({
      to: c.email,
      subject: `Your RankViper monthly report — ${new Date().toLocaleString('en', { month: 'long' })}`,
      html: layout('Your month in search + AI visibility', body),
    });
    if (ok) {
      await q('INSERT INTO report_sends (customer_id) VALUES ($1)', [c.id]).catch(() => {});
      sent++;
    }
  }
  if (sent) console.log(`[report] monthly reports sent: ${sent}`);
  return sent;
}
