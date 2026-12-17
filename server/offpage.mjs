// server/offpage.mjs — free off-page audit: domain age (RDAP), public web
// mentions (DuckDuckGo HTML — no key), which of our verified directories
// already list the site, and an authority/visibility estimate.
import { loadJSON } from '../src/state.mjs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) RankViperAudit/1.0';
const FETCH_TIMEOUT = 12000;

async function fetchText(url, timeout = FETCH_TIMEOUT) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': UA, Accept: 'text/html,application/json' }, redirect: 'follow' });
    if (!r.ok) return null;
    return await r.text();
  } catch { return null; } finally { clearTimeout(t); }
}

// Domain registration age — real data from public RDAP (no key).
async function domainAge(domain) {
  const tld = domain.split('.').pop();
  const endpoints = ['com', 'net'].includes(tld)
    ? [`https://rdap.verisign.com/${tld}/v1/domain/${domain}`]
    : [`https://rdap.org/domain/${domain}`];
  for (const ep of endpoints) {
    const txt = await fetchText(ep);
    if (!txt) continue;
    try {
      const j = JSON.parse(txt);
      const reg = (j.events || []).find(e => /registration/i.test(e.eventAction || ''))?.eventDate;
      if (!reg) continue;
      const years = Math.max(0, (Date.now() - new Date(reg).getTime()) / 31557600000);
      return { registered: reg.slice(0, 10), years: Math.round(years * 10) / 10 };
    } catch {}
  }
  return null;
}

// Public web mentions — Bing public results for the quoted domain (no key).
async function webMentions(domain) {
  const html = await fetchText(`https://www.bing.com/search?q=${encodeURIComponent('"' + domain + '"')}&count=30`,
    FETCH_TIMEOUT);
  if (!html) return null;
  const links = [...html.matchAll(/<h2><a[^>]*href="([^"]+)"/g)].map(m => m[1]);
  const titles = [...html.matchAll(/<h2><a[^>]*>(.*?)<\/a>/g)]
    .map(m => m[1].replace(/<[^>]+>/g, '').trim());
  const unwrap = raw => {
    // bing wraps targets in /ck/a redirects: &u=a1<base64url>
    const enc = (raw.match(/[?&]u=a1([A-Za-z0-9_-]+)/) || [])[1];
    if (enc) { try { return Buffer.from(enc, 'base64url').toString('utf8'); } catch {} }
    return raw;
  };
  const found = [];
  for (const [i, raw] of links.entries()) {
    try {
      const u = new URL(unwrap(raw.replace(/&amp;/g, '&')));
      const host = u.hostname.replace(/^www\./, '');
      if (!host || host === domain || host.endsWith('.' + domain) || /bing|microsoft/.test(host)) continue;
      found.push({ url: u.href, host, title: titles[i] || '' });
    } catch {}
  }
  const uniq = [...new Set(found.map(f => f.host))];
  return { results: found.slice(0, 12), uniqueDomains: uniq, count: uniq.length };
}

// Pages of the domain seen in the latest Common Crawl — real "index presence".
async function commonCrawlPages(domain) {
  const idx = await fetchText('https://index.commoncrawl.org/collinfo.json', 8000);
  if (!idx) return null;
  try {
    const api = JSON.parse(idx)[0]?.['cdx-api'];
    if (!api) return null;
    const txt = await fetchText(`${api}?url=${domain}&matchType=domain&output=json&filter=status:200`, 20000);
    if (!txt) return null;
    return txt.trim().split('\n').filter(Boolean).length;
  } catch { return null; }
}

// Which of our verified directories already show the site in public mentions.
function matchDirectoryMentions(mentions, domain) {
  if (!mentions) return { alreadyOn: [], missingTop: [] };
  const dirs = loadJSON('verified-directories.json', []);
  const mentioned = new Set(mentions.uniqueDomains.map(h => h.replace(/^www\./, '')));
  const alreadyOn = dirs.filter(d => {
    const dd = (d.domain || '').replace(/^www\./, '');
    return dd && (mentioned.has(dd) || mentions.uniqueDomains.some(h => h.endsWith('.' + dd) || dd.endsWith('.' + h)));
  }).map(d => d.name);
  const missingTop = dirs.filter(d => (d.tier || 3) === 1 && !alreadyOn.includes(d.name)).slice(0, 12).map(d => d.name);
  return { alreadyOn, missingTop };
}

// Estimated authority 0-100 — our own honest formula, clearly labeled.
function authority({ age, mentionCount, citedDirs, crawled }) {
  let s = 8;
  s += Math.min(28, mentionCount * 2.5);
  s += Math.min(18, (age?.years || 0) * 4);
  s += Math.min(28, citedDirs * 6);
  s += Math.min(12, Math.log10((crawled || 0) + 1) * 6);
  s = Math.min(100, Math.round(s));
  const label = s >= 70 ? 'strong' : s >= 45 ? 'established' : s >= 25 ? 'emerging' : 'new site';
  return { score: s, label };
}

export async function offpageAudit(url) {
  const domain = new URL(url.startsWith('http') ? url : `https://${url}`).hostname.replace(/^www\./, '');
  const [age, mentions, crawled] = await Promise.all([
    domainAge(domain).catch(() => null),
    webMentions(domain).catch(() => null),
    commonCrawlPages(domain).catch(() => null),
  ]);
  const { alreadyOn, missingTop } = matchDirectoryMentions(mentions, domain);
  const mentionCount = mentions?.count || 0;
  return {
    domain, age, crawledPages: crawled,
    mentions: mentions ? { count: mentionCount, samples: mentions.results.slice(0, 8) } : null,
    alreadyListed: alreadyOn, missingDirectories: missingTop,
    authority: authority({ age, mentionCount, citedDirs: alreadyOn.length, crawled }),
  };
}
