// server/pdfreport.mjs — branded PDF report for a paid order.
// Renders the same data the dashboard shows (audit, fix plan, submissions,
// AI citations, competitors) to print-ready HTML → Chromium page.pdf().
// Whitelabel orders get neutral branding — agencies resell these.
import { chromium } from 'playwright';
import { orderStatus } from './queue.mjs';

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const STATUS_LABEL = {
  queued: 'queued', submitted: 'submitted', 'awaiting-email': 'awaiting email', 'email-confirmed': 'email confirmed',
  pending_review: 'in review', link_posted: 'link posted', live: 'live ✓', dropped: 'dropped',
  rejected: 'rejected', 'already-listed': 'already listed', unclear: 'unclear', failed: 'failed', expired: 'expired',
};

let _browser = null;
async function browser() {
  if (!_browser || !_browser.isConnected()) _browser = await chromium.launch({ headless: true });
  return _browser;
}
export async function closePdfBrowser() { await _browser?.close().catch(() => {}); _browser = null; }

function brandBlock(wl) {
  if (wl) return `<div class="brand">SEO Performance Report</div><div class="brand-sub">Prepared by your SEO provider</div>`;
  return `<div class="brand">Rank<span class="accent">Viper</span></div><div class="brand-sub">rankviper.com · verified SEO + AI-visibility report</div>`;
}

function checksTable(checks) {
  if (!checks?.length) return '';
  const icon = { pass: '✓', warn: '!', fail: '✗' };
  const rows = checks.map(c => `<tr>
    <td class="st-${c.status}">${icon[c.status] || '·'}</td>
    <td>${esc(c.label)}<div class="mut">${esc(c.group)}</div></td>
    <td class="mut">${esc(c.detail || '').slice(0, 140)}</td>
    <td class="fix">${c.status === 'pass' ? '' : esc(c.fix || '').slice(0, 140)}</td>
  </tr>`).join('');
  return `<table><thead><tr><th></th><th>Check</th><th>Found</th><th>Recommended fix</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function submissionsTable(subs) {
  if (!subs?.length) return '';
  const rows = subs.map(s => `<tr>
    <td>${esc(s.dir_name)}<div class="mut">${esc(s.domain || '')}</div></td>
    <td class="st-${s.status === 'live' ? 'pass' : ['rejected', 'failed', 'dropped'].includes(s.status) ? 'fail' : 'warn'}">${STATUS_LABEL[s.status] || esc(s.status)}</td>
    <td class="mut">${s.check_url ? `<a href="${esc(s.check_url)}">${esc(s.check_url.replace(/^https?:\/\//, '').slice(0, 60))}</a>` : '—'}</td>
    <td>${s.dofollow ? 'dofollow' : s.status === 'live' ? 'link' : '—'}</td>
  </tr>`).join('');
  return `<table><thead><tr><th>Directory</th><th>Status</th><th>Verified URL</th><th>Link type</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function guardSection(guard) {
  const g = guard?.latest;
  if (!g) return '';
  const SEVC = { critical: '#a32d2d', warn: '#b3541e', info: '#67726a' };
  const rows = (g.issues || []).map(i => `<tr>
    <td style="color:${SEVC[i.sev] || '#67726a'};font-weight:700">${esc(i.sev)}</td>
    <td>${esc(i.what)}<div class="mut">${esc((i.page || '').replace(/^https?:\/\//, '').slice(0, 80))}</div></td>
    <td class="fix">${esc(i.fix || '')}</td></tr>`).join('');
  const trend = (guard.visibility || []).map(v => v.score).reverse().join(' → ');
  return `<h2>Site Guard — weekly health check — ${g.score}/100</h2>
    <div class="score-row"><div class="stat"><b>${g.score}</b><span>guard score</span></div>
    <div class="stat"><b>${g.pages_checked}</b><span>pages checked</span></div>
    <div class="stat"><b>${(g.issues || []).length}</b><span>issues found</span></div></div>
    ${rows ? `<table><thead><tr><th>Severity</th><th>Issue</th><th>Fix</th></tr></thead><tbody>${rows}</tbody></table>`
           : '<p style="font-size:12px;color:#0e4f38;font-weight:600">No issues found — titles, meta, schema, indexability and internal links all clean.</p>'}
    ${trend ? `<p style="font-size:11px;color:#67726a;margin-top:8px">AI visibility trend (weekly): ${trend}</p>` : ''}`;
}

export function renderReportHtml({ order, submissions, counts, geo, guard, whitelabel }) {
  const a = order.audit || {};
  const date = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  const live = counts?.live || 0;
  const inPipe = (counts?.submitted || 0) + (counts?.pending_review || 0) + (counts?.['email-confirmed'] || 0) + (counts?.link_posted || 0);
  const geoRows = (geo || []).map(g => {
    const comp = g.competitors ? Object.entries(g.competitors).map(([n, c]) => `${esc(n)} ${c.named}/${c.total}`).join(' · ') : '';
    return `<tr><td>Day ${g.day}</td><td><b>${g.named}/${g.total}</b> AI answers name the brand</td><td class="mut">${comp}</td><td class="mut">${new Date(g.created_at).toLocaleDateString()}</td></tr>`;
  }).join('');

  const sum = a.summary || {};
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    @page { margin: 18mm 16mm; }
    * { box-sizing: border-box; }
    body { font-family: -apple-system, 'Segoe UI', Arial, sans-serif; color: #1c2420; font-size: 12px; line-height: 1.45; }
    .brand { font-family: Georgia, serif; font-size: 26px; } .accent { color: #0e4f38; font-style: italic; }
    .brand-sub { color: #67726a; font-size: 11px; margin-top: 2px; }
    header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0e4f38; padding-bottom: 12px; margin-bottom: 18px; }
    h1 { font-family: Georgia, serif; font-weight: 500; font-size: 20px; margin: 0; }
    h2 { font-family: Georgia, serif; font-weight: 500; font-size: 16px; margin: 22px 0 8px; border-bottom: 1px solid #e3ddcf; padding-bottom: 4px; }
    .meta { text-align: right; font-size: 11px; color: #67726a; }
    .score-row { display: flex; gap: 14px; margin: 14px 0; }
    .stat { flex: 1; background: #f7f4ec; border-radius: 8px; padding: 12px; text-align: center; }
    .stat b { display: block; font-size: 24px; color: #0e4f38; } .stat span { font-size: 10px; color: #67726a; text-transform: uppercase; letter-spacing: .05em; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th { text-align: left; font-size: 10px; text-transform: uppercase; letter-spacing: .05em; color: #67726a; border-bottom: 1px solid #cfc9b8; padding: 4px 6px; }
    td { border-bottom: 1px solid #eee9db; padding: 5px 6px; vertical-align: top; }
    .mut { color: #98a29a; font-size: 10px; } .fix { color: #4a5568; font-size: 10px; }
    .st-pass { color: #0e4f38; font-weight: 700; } .st-warn { color: #b3541e; font-weight: 700; } .st-fail { color: #a32d2d; font-weight: 700; }
    a { color: #0e4f38; text-decoration: none; }
    .foot { margin-top: 26px; padding-top: 10px; border-top: 1px solid #e3ddcf; font-size: 10px; color: #98a29a; }
  </style></head><body>
    <header><div>${brandBlock(whitelabel)}</div>
      <div class="meta"><h1>${esc(order.site_name || order.site_url)}</h1>
      ${esc(order.site_url)}<br>Report generated ${date} · Plan: ${esc(order.sku)}</div></header>

    ${a.score != null ? `<h2>On-page audit — ${a.score}/100 (grade ${esc(a.grade || '?')})</h2>
    <div class="score-row">
      <div class="stat"><b>${a.score}</b><span>score</span></div>
      <div class="stat"><b>${sum.pass || 0}</b><span>checks passing</span></div>
      <div class="stat"><b>${sum.warn || 0}</b><span>warnings</span></div>
      <div class="stat"><b>${sum.fail || 0}</b><span>failing</span></div>
    </div>
    ${checksTable(a.checks)}` : ''}

    ${submissions?.length ? `<h2>Directory citations — ${live} verified live</h2>
    <div class="score-row">
      <div class="stat"><b>${live}</b><span>verified live</span></div>
      <div class="stat"><b>${inPipe}</b><span>in review</span></div>
      <div class="stat"><b>${submissions.length}</b><span>total submitted</span></div>
    </div>
    ${submissionsTable(submissions)}` : ''}

    ${geoRows ? `<h2>AI citation checks</h2><table><thead><tr><th>Check</th><th>Your brand</th><th>Competitors</th><th>Date</th></tr></thead><tbody>${geoRows}</tbody></table>` : ''}

    ${guardSection(guard)}

    <div class="foot">${whitelabel ? 'Report generated ' + date + '.' : `Generated by RankViper — rankviper.com · ${date}. Verification is live-link checked; screenshots available on your dashboard.`}</div>
  </body></html>`;
}

// Paid orders only — this is a deliverable, not a free sample.
export async function orderPdf(publicId) {
  const data = await orderStatus(publicId);
  if (!data?.order) return null;
  if (!data.order.paid) return { error: 'payment required' };
  const html = renderReportHtml({ ...data, whitelabel: !!data.order.whitelabel });
  const b = await browser();
  const ctx = await b.newContext();
  try {
    const page = await ctx.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    const pdf = await page.pdf({ format: 'A4', printBackground: true });
    return { pdf, name: `rankviper-report-${publicId}.pdf` };
  } finally { await ctx.close().catch(() => {}); }
}
