// Verify submitted listings: fetch the recorded resultUrl and check
// whether a link to our domain exists and if it's dofollow.
import { loadKit, saveEntry, loadState } from './state.mjs';

export async function checkListing(siteId, dirName, entry) {
  const kit = loadKit(siteId);
  const url = entry.resultUrl || entry.finalUrl;
  if (!url) return { live: 'unknown', note: 'no result URL recorded' };
  let html;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' },
      redirect: 'follow',
      signal: AbortSignal.timeout(20000),
    });
    html = await res.text();
    if (!res.ok) return { live: 'no', note: `HTTP ${res.status}` };
  } catch (e) {
    return { live: 'unknown', note: `fetch failed: ${String(e).slice(0, 80)}` };
  }
  const domain = kit.domain.replace(/\./g, '\\.');
  const linkRe = new RegExp(`<a[^>]+href=["'][^"']*${domain}[^"']*["'][^>]*>`, 'gi');
  const links = html.match(linkRe) || [];
  if (!links.length) {
    // maybe the page exists but links to us via redirect or the site is mentioned without a link
    if (new RegExp(domain, 'i').test(html)) return { live: 'yes', dofollow: false, note: 'page mentions domain, no direct link found' };
    return { live: 'no', note: 'page fetched but no link/mention found' };
  }
  const dofollow = links.some(l => !/rel=["'][^"']*(nofollow|sponsored|ugc)[^"']*["']/i.test(l));
  return { live: 'yes', dofollow, linksFound: links.length, checkedUrl: url };
}

export async function checkAll(siteId, log = console.log) {
  const state = loadState(siteId);
  let live = 0, checked = 0;
  for (const [name, entry] of Object.entries(state)) {
    if (!['submitted', 'awaiting-email', 'unclear'].includes(entry.status)) continue;
    const r = await checkListing(siteId, name, entry);
    saveEntry(siteId, name, { check: r });
    checked++;
    if (r.live === 'yes') live++;
    log(`${r.live === 'yes' ? '✓' : '·'} ${name}: ${r.live}${r.dofollow ? ' (dofollow)' : ''} ${r.note || ''}`);
  }
  return { checked, live };
}
