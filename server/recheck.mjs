// server/recheck.mjs — verify listings actually went live + dofollow.
// This is the honest metric the incumbent hides behind "accepted".
import fs from 'node:fs';
import path from 'node:path';
import { pool, q, one } from './db.mjs';
import { SKUS } from './plans.mjs';
import { pingOne } from '../src/indexer.mjs';
import { launchBrowser, newContext } from '../src/run.mjs';
import { ROOT } from '../src/state.mjs';
import { listingFromHtml, NONLISTING_PATH } from '../src/listing.mjs';

const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' };

function matchLinks(html, domain) {
  const re = new RegExp(`<a[^>]+href=["'][^"']*${domain.replace(/\./g, '\\.')}[^"']*["'][^>]*>`, 'gi');
  const links = html.match(re) || [];
  if (!links.length) {
    if (new RegExp(domain, 'i').test(html)) return { live: 'mention', dofollow: false, note: 'page mentions domain, no direct link' };
    return { live: 'no', note: 'no link/mention found' };
  }
  const dofollow = links.some(l => !/rel=["'][^"']*(nofollow|sponsored|ugc)[^"']*["']/i.test(l));
  return { live: 'yes', dofollow, linksFound: links.length };
}

let _browser = null;
export async function closeBrowser() { await _browser?.close().catch(() => {}); _browser = null; }
// Real browser fallback for domains that 403/429 plain fetch (Cloudflare etc.)
// When the listing verifies live we also capture a screenshot of the actual
// listing page — real visual proof for the customer dashboard.
async function checkUrlBrowser(url, domain, proofDir, dirName, siteName) {
  try {
    _browser = _browser || await launchBrowser({});
    const context = await newContext(_browser, {});
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => null);
    await page.waitForTimeout(2500);
    const html = await page.content();
    const botwall = /just a moment|checking your browser|verify you are/i.test(await page.title().catch(() => ''));
    if (botwall) { await context.close().catch(() => {}); return { live: 'unknown', note: 'bot wall — cannot verify' }; }
    const r = matchLinks(html, domain);
    r.listingUrl = listingFromHtml(html, new URL(url).hostname, domain, siteName);
    if ((r.live === 'yes' || r.live === 'mention') && proofDir) {
      fs.mkdirSync(proofDir, { recursive: true });
      // frame the proof, don't take a random top-of-page shot: scroll the
      // customer's link into view, highlight it, stamp when + what verified
      const link = await page.$(`a[href*="${domain}"]`).catch(() => null);
      if (link) {
        await link.evaluate((n, dom) => {
          n.scrollIntoView({ block: 'center' });
          n.style.outline = '3px solid #16a34a';
          n.style.outlineOffset = '3px';
          n.style.borderRadius = '3px';
          n.style.background = '#dcfce7';
          const badge = document.createElement('div');
          badge.textContent = `✓ verified live — ${dom} — ${new Date().toISOString().slice(0, 10)}`;
          Object.assign(badge.style, { position: 'fixed', bottom: '10px', right: '10px', zIndex: 2147483647,
            background: '#14532d', color: '#fff', font: '600 12px/1.4 system-ui', padding: '6px 10px',
            borderRadius: '8px', boxShadow: '0 2px 8px rgba(0,0,0,.3)' });
          document.body.appendChild(badge);
        }, domain).catch(() => {});
        await page.waitForTimeout(500);
      }
      const p = path.join(proofDir, `${dirName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-live.png`);
      await page.screenshot({ path: p }).catch(() => {});
      r.shotPath = path.relative(ROOT, p).replace(/\\/g, '/');
    }
    await context.close().catch(() => {});
    return r;
  } catch (e) {
    return { live: 'unknown', note: `browser check failed: ${String(e).slice(0, 60)}` };
  }
}

async function checkUrl(url, domain, proofDir, dirName, siteName) {
  let html;
  try {
    const res = await fetch(url, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(20000) });
    if (!res.ok) {
      // bot-protected site → verify through a real browser instead of
      // reporting "no link" blindly
      if (res.status === 403 || res.status === 429 || res.status === 503)
        return checkUrlBrowser(url, domain, proofDir, dirName, siteName);
      return { live: 'no', note: `HTTP ${res.status}` };
    }
    html = await res.text();
  } catch (e) {
    return { live: 'unknown', note: `fetch failed: ${String(e).slice(0, 80)}` };
  }
  const r = matchLinks(html, domain);
  r.listingUrl = listingFromHtml(html, new URL(url).hostname, domain, siteName);
  return r;
}

const CHECKABLE = ['submitted', 'awaiting-email', 'email-confirmed', 'link_posted', 'pending_review', 'unclear', 'live', 'dropped', 'already-listed'];

export async function recheckOrder(orderId) {
  const rows = await q(
    `SELECT s.id, s.dir_name, s.final_url, s.status, s.dofollow, s.visible, t.url AS site_url, t.name AS site_name, o.public_id
     FROM submissions s JOIN orders o ON o.id=s.order_id JOIN sites t ON t.id=o.site_id
     WHERE s.order_id=$1 AND s.status = ANY($2) AND s.final_url IS NOT NULL`, [orderId, CHECKABLE]);
  const domain = new URL(rows[0]?.site_url || 'https://x.invalid').hostname.replace(/^www\./, '');
  const siteName = rows[0]?.site_name;
  const proofDir = path.join(ROOT, 'runs', rows[0]?.public_id || 'misc');
  let live = 0, dofollow = 0, dropped = 0;
  for (const s of rows) {
    const r = await checkUrl(s.final_url, domain, proofDir, s.dir_name, siteName);
    // The recorded final_url is often the submit/register page — which can
    // never be "the listing". If the page itself links to a listing-like URL
    // (our slug/domain in the path), verify THAT and report it as the link.
    let verifiedUrl = s.final_url;
    if ((r.live === 'yes' || r.live === 'mention') && r.listingUrl) {
      const rr = await checkUrl(r.listingUrl, domain, proofDir, s.dir_name, siteName);
      if (rr.live === 'yes' || rr.live === 'mention') {
        verifiedUrl = r.listingUrl;
        if (rr.shotPath) r.shotPath = rr.shotPath;
        if (rr.dofollow !== undefined) r.dofollow = rr.dofollow;
      }
    }
    if ((r.live === 'yes' || r.live === 'mention') && verifiedUrl === s.final_url
        && NONLISTING_PATH.test(new URL(s.final_url).pathname)) {
      r.live = 'unknown';
      r.note = 'submission/auth page — public listing URL not published yet';
    }
    if (r.live === 'yes' || r.live === 'mention') {
      live++;
      if (r.dofollow) dofollow++;
      // mention w/o link = "link posted" (page exists); real link = "live"
      const next = r.dofollow || r.live === 'yes' ? 'live' : 'link_posted';
      await q(`UPDATE submissions SET status=$4, live_at=COALESCE(live_at,now()), dofollow=$2,
               check_url=$3, last_checked=now(), note=COALESCE(note,'') || ' · verified ${next === 'live' ? 'live' : 'posted'}',
               shot_path=COALESCE($5, shot_path),
               visible = CASE WHEN (SELECT value FROM settings WHERE key='auto_push') = '1' THEN true ELSE visible END
               WHERE id=$1`,
        [s.id, !!r.dofollow, verifiedUrl, next, r.shotPath || null]);
      await pingOne(verifiedUrl);
    } else {
      if (s.status === 'live' && s.visible) dropped++;
      await q(`UPDATE submissions SET status=CASE WHEN status='live' THEN 'dropped' ELSE status END,
               dofollow=$2, last_checked=now(), note=$3 WHERE id=$1`,
        [s.id, false, `recheck: ${r.note}`]);
    }
  }
  if (dropped) await alert(orderId, 'warn', `${dropped} listing(s) dropped since last check — flagged for re-run`);
  return { checked: rows.length, live, dofollow, dropped };
}

// Monitoring subscription: sites with monitor_until > now get a weekly pass.
export async function monitorPass() {
  const sites = await q(
    `SELECT s.id, s.url, o.id AS order_id, o.public_id FROM sites s
     JOIN orders o ON o.site_id=s.id
     WHERE s.monitor_until > now() AND o.paid IS TRUE ORDER BY o.created_at DESC`);
  const seen = new Set();
  let checked = 0;
  for (const s of sites) {
    if (seen.has(s.id)) continue; // newest order per site only
    seen.add(s.id);
    const stale = await one(
      `SELECT count(*)::int AS n FROM submissions WHERE order_id=$1
         AND status = ANY($2) AND (last_checked IS NULL OR last_checked < now() - interval '7 days')`, [s.order_id, CHECKABLE]);
    if (!stale?.n) continue;
    const r = await recheckOrder(s.order_id);
    checked += r.checked;
  }
  return checked;
}

// Submissions that went live get re-verified; anything past 14 days since
// submission without a check gets verified too (day-14 live report).
export async function recheckDue() {
  const orders = await q(
    `SELECT DISTINCT o.id FROM orders o JOIN submissions s ON s.order_id=o.id
     WHERE o.status IN ('done','scheduled','running')
       AND s.status = ANY($1)
       AND (s.last_checked IS NULL OR s.last_checked < now() - interval '13 days')
       AND s.updated_at < now() - interval '13 days'`, [CHECKABLE]);
  let n = 0;
  for (const o of orders.slice(0, 3)) n += (await recheckOrder(o.id)).checked;
  return n;
}

// Recent submissions rechecked every DL_RECHECK_HOURS (default 4) — this is
// the "check every 3-4 hours" cadence the admin/user dashboards reflect.
export async function recheckRecent() {
  const hours = +(process.env.DL_RECHECK_HOURS || 4);
  const orders = await q(
    `SELECT DISTINCT o.id FROM orders o JOIN submissions s ON s.order_id=o.id
     WHERE o.status IN ('done','scheduled','running')
       AND s.status = ANY($1)
       AND (s.last_checked IS NULL OR s.last_checked < now() - make_interval(hours => $2))
       AND s.updated_at < now() - make_interval(hours => $2)`, [CHECKABLE, hours]);
  let n = 0;
  for (const o of orders.slice(0, 4)) n += (await recheckOrder(o.id)).checked;
  return n;
}

export async function alert(orderId, level, message) {
  await q(`INSERT INTO alerts (order_id, level, message) VALUES ($1,$2,$3)`, [orderId, level, message]);
}

// Verified-listings guarantee: orders 60+ days past finish under target get a
// one-time ops alert — make-good is a re-run or a partial refund, not silence.
export async function guaranteeDue() {
  const rows = await q(
    `SELECT o.id, o.sku, o.public_id,
            (SELECT count(*)::int FROM submissions s WHERE s.order_id=o.id AND s.status='live') AS live
     FROM orders o
     WHERE o.status='done' AND o.finished_at < now() - interval '60 days'
       AND NOT EXISTS (SELECT 1 FROM alerts a WHERE a.order_id=o.id AND a.message LIKE 'guarantee:%')`);
  let n = 0;
  for (const o of rows) {
    const target = SKUS[o.sku]?.guarantee;
    if (!target || o.live >= target) continue;
    await alert(o.id, 'warn',
      `guarantee: ${o.live}/${target} verified listings — under target. Re-run submissions or refund the difference.`);
    n++;
  }
  if (n) console.log(`[recheck] ${n} order(s) below verified-listings guarantee`);
  return n;
}
