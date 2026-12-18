// server/siteguard.mjs — Site Guard: weekly automated health checks on customer
// content sites. Crawls key pages, flags on-page issues, suggests fixes.
// MVP: crawl-based (no Search Console OAuth yet) — meta/title/schema/indexability/
// broken internal links. Results surface in the content dashboard + monthly report.
import { q, one } from './db.mjs';

export async function ensureSiteGuardSchema() {
  await q(`CREATE TABLE IF NOT EXISTS siteguard_checks (
    id SERIAL PRIMARY KEY,
    site_id uuid REFERENCES content_sites(id),
    run_at TIMESTAMPTZ DEFAULT now(),
    pages_checked INT DEFAULT 0,
    issues JSONB DEFAULT '[]',
    score INT
  )`);
}

const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; RankViper-Guard/1.0)' };

async function fetchPage(url) {
  try {
    const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(12000), redirect: 'follow' });
    const html = await r.text();
    return { ok: r.ok, status: r.status, html, finalUrl: r.url };
  } catch (e) { return { ok: false, status: 0, error: e.message, html: '' }; }
}

function auditHtml(html, url) {
  const issues = [];
  const m = (re) => (html.match(re) || [])[1] || '';
  const title = m(/<title[^>]*>([^<]*)<\/title>/i);
  const desc = m(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)/i)
    || m(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i);
  const noindex = /<meta[^>]+name=["']robots["'][^>]+content=["'][^"']*noindex/i.test(html);
  const canonical = m(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']*)/i);
  const jsonld = /<script[^>]+type=["']application\/ld\+json["']/i.test(html);
  const og = /<meta[^>]+property=["']og:title["']/i.test(html);
  const h1count = (html.match(/<h1[\s>]/gi) || []).length;

  if (noindex) issues.push({ sev: 'critical', what: 'page is noindex — Google will not rank it', fix: 'remove the noindex meta tag or fix your SEO plugin settings' });
  if (!title) issues.push({ sev: 'critical', what: 'missing <title>', fix: 'add a unique title tag (50-60 chars)' });
  else if (title.length < 25) issues.push({ sev: 'warn', what: `title too short (${title.length} chars)`, fix: 'expand to 50-60 chars with the primary keyword near the front' });
  else if (title.length > 65) issues.push({ sev: 'warn', what: `title too long (${title.length} chars) — Google truncates`, fix: 'trim to under 60 chars' });
  if (!desc) issues.push({ sev: 'warn', what: 'missing meta description', fix: 'write a 140-160 char description with the answer-first hook' });
  else if (desc.length > 170) issues.push({ sev: 'info', what: `meta description long (${desc.length} chars)`, fix: 'trim to ~155 chars' });
  if (h1count === 0) issues.push({ sev: 'warn', what: 'no H1 heading', fix: 'add one H1 matching the page intent' });
  if (h1count > 1) issues.push({ sev: 'info', what: `${h1count} H1 headings — dilutes focus`, fix: 'use a single H1, demote the rest to H2' });
  if (!jsonld) issues.push({ sev: 'warn', what: 'no structured data (JSON-LD)', fix: 'add Article/Organization/FAQPage schema — our autopilot does this automatically' });
  if (!og) issues.push({ sev: 'info', what: 'missing Open Graph tags', fix: 'add og:title/og:description/og:image for social shares' });
  if (!canonical) issues.push({ sev: 'info', what: 'no canonical link', fix: 'add rel=canonical to avoid duplicate-content splits' });
  return { issues, title, desc: desc.slice(0, 200) };
}

// check one site: homepage + up to 4 recent article URLs we published
export async function guardSite(siteId) {
  await ensureSiteGuardSchema();
  const site = await one('SELECT * FROM content_sites WHERE id=$1', [siteId]);
  if (!site) throw new Error('site not found');
  const base = site.wp_url || `https://${site.domain}`;
  const targets = [base.replace(/\/$/, '') + '/'];
  const arts = await q(
    `SELECT post_url FROM content_articles WHERE site_id=$1 AND post_url IS NOT NULL AND status IN ('published','draft')
     ORDER BY created_at DESC LIMIT 4`, [siteId]);
  for (const a of arts) targets.push(a.post_url);

  const allIssues = [];
  let checked = 0;
  const internalLinks = new Set();
  for (const url of targets) {
    const p = await fetchPage(url);
    if (!p.ok) {
      allIssues.push({ sev: 'critical', page: url, what: p.status ? `HTTP ${p.status}` : `unreachable (${p.error})`, fix: 'check hosting, SSL certificate, and that the URL still exists' });
      continue;
    }
    checked++;
    const r = auditHtml(p.html, url);
    for (const i of r.issues) allIssues.push({ ...i, page: url });
    // collect internal links from homepage for broken-link spot check
    if (url === targets[0]) {
      for (const mm of p.html.matchAll(/href=["']([^"'#]+)["']/gi)) {
        const h = mm[1];
        if (h.startsWith('/') || h.includes(site.domain)) {
          try { internalLinks.add(new URL(h, url).href.split(/[?#]/)[0]); } catch {}
        }
      }
    }
  }
  // spot-check up to 6 internal links for broken pages
  const links = [...internalLinks].filter(u => !/\.(jpg|png|css|js|svg|ico|woff)/i.test(u)).slice(0, 6);
  for (const u of links) {
    if (targets.includes(u) || u === targets[0]) continue;
    const p = await fetchPage(u);
    if (!p.ok && p.status !== 0) allIssues.push({ sev: 'warn', page: u, what: `broken internal link — HTTP ${p.status}`, fix: 'fix the link target or set up a redirect' });
  }

  const crit = allIssues.filter(i => i.sev === 'critical').length;
  const warn = allIssues.filter(i => i.sev === 'warn').length;
  const score = Math.max(0, 100 - crit * 25 - warn * 8 - allIssues.filter(i => i.sev === 'info').length * 2);
  await q('INSERT INTO siteguard_checks (site_id, pages_checked, issues, score) VALUES ($1,$2,$3,$4)',
    [siteId, checked, JSON.stringify(allIssues), score]);
  return { siteId, pagesChecked: checked, issues: allIssues, score };
}

// weekly sweep: every active content site without a check in 7 days
export async function guardWeekly() {
  await ensureSiteGuardSchema();
  const rows = await q(
    `SELECT s.id FROM content_sites s WHERE s.status='active'
       AND NOT EXISTS (SELECT 1 FROM siteguard_checks g WHERE g.site_id=s.id AND g.run_at > now() - interval '7 days')`);
  for (const r of rows.slice(0, 4)) {
    try {
      const out = await guardSite(r.id);
      console.log(`[guard] site ${r.id}: score ${out.score}, ${out.issues.length} issues`);
    } catch (e) { console.error(`[guard] site ${r.id}:`, e.message); }
  }
  return rows.length;
}

export async function guardHistory(siteId) {
  await ensureSiteGuardSchema();
  return q('SELECT run_at, pages_checked, issues, score FROM siteguard_checks WHERE site_id=$1 ORDER BY run_at DESC LIMIT 8', [siteId]);
}
