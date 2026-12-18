// server/tools.mjs — free SEO tools: fetch/parse utilities + AI-powered tools.
// Every endpoint: POST /api/tools/<name> — JSON in, JSON out. No accounts, no storage.
import { askText } from '../src/llm.mjs';

const UA = 'Mozilla/5.0 (compatible; RankViper-Tools/1.0; +https://rankviper.com/tools)';
const TIMEOUT = 15000;

export const fetchPage = async (url, { method = 'GET', redirect = 'follow' } = {}) => {
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(TIMEOUT), redirect, method });
  const text = method === 'HEAD' ? '' : await res.text();
  return { res, text, finalUrl: res.url, status: res.status, headers: Object.fromEntries(res.headers.entries()) };
};

export const normUrl = u => {
  u = String(u || '').trim();
  if (!u) return null;
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  try { return new URL(u).href; } catch { return null; }
};

const strip = html => html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

// approximate Google pixel width (proportional font rendering)
const px = s => {
  let w = 0;
  for (const ch of String(s || '')) w += /[A-Z@MW]/.test(ch) ? 13 : /[a-z0-9]/.test(ch) ? 7 : /\s/.test(ch) ? 4 : 8;
  return w;
};

// ---------- robots.txt ----------
function parseRobots(txt) {
  const groups = [];
  let cur = null;
  const sitemaps = [];
  for (const raw of txt.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const m = line.match(/^([\w-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const key = m[1], val = m[2];
    if (/^user-agent$/i.test(key)) {
      if (!cur || cur.rules.length) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase());
    } else if (/^(disallow|allow)$/i.test(key) && cur) {
      cur.rules.push({ type: key.toLowerCase(), path: val });
    } else if (/^sitemap$/i.test(key)) sitemaps.push(val);
  }
  return { groups, sitemaps };
}

function robotsAllows(groups, ua, path) {
  const g = groups.filter(gr => gr.agents.some(a => a === '*' || ua.toLowerCase().startsWith(a.replace(/\*$/, '')) || a.includes(ua.toLowerCase())));
  if (!g.length) return { allowed: true, rule: 'no matching group — allowed' };
  let best = null;
  for (const gr of g) for (const r of gr.rules) {
    if (!r.path) continue;
    if (path.startsWith(r.path.replace(/\*$/, '')) && (!best || r.path.length > best.path.length)) best = r;
  }
  if (!best) return { allowed: true, rule: 'no matching rule — allowed' };
  return { allowed: best.type === 'allow', rule: `${best.type}: ${best.path}` };
}

export async function robotsTest({ url, ua: agent }) {
  const u = normUrl(url);
  if (!u) throw new Error('valid url required');
  const origin = new URL(u).origin;
  const { text, status } = await fetchPage(origin + '/robots.txt');
  if (status >= 400) return { robotsUrl: origin + '/robots.txt', exists: false, note: `no robots.txt (HTTP ${status}) — everything is allowed to every crawler`, bots: {} };
  const { groups, sitemaps } = parseRobots(text);
  const path = new URL(u).pathname + new URL(u).search;
  const bots = {};
  const names = [agent, 'googlebot', 'bingbot', 'gptbot', 'oai-searchbot', 'claudebot', 'perplexitybot', 'google-extended', 'meta-externalagent'].filter(Boolean);
  for (const b of [...new Set(names)]) bots[b] = robotsAllows(groups, b, path);
  return { robotsUrl: origin + '/robots.txt', exists: true, testedUrl: u, sitemaps, groups: groups.length, bots, raw: text.slice(0, 4000) };
}

export async function robotsGen({ sitemap, blockAi, blockAll, extra = '' }) {
  const lines = ['User-agent: *', blockAll ? 'Disallow: /' : 'Allow: /', ''];
  if (blockAi) {
    for (const bot of ['GPTBot', 'OAI-SearchBot', 'ClaudeBot', 'PerplexityBot', 'Google-Extended', 'Meta-ExternalAgent', 'CCBot', 'Bytespider']) {
      lines.push(`User-agent: ${bot}`, 'Disallow: /', '');
    }
  }
  if (String(extra).trim()) lines.push('# custom rules', ...String(extra).split('\n').map(l => l.trim()).filter(Boolean), '');
  if (sitemap) lines.push(`Sitemap: ${normUrl(sitemap) || sitemap}`);
  return { robotsTxt: lines.join('\n').trim() + '\n' };
}

// ---------- sitemap ----------
export async function sitemapValidate({ url }) {
  const u = normUrl(url);
  if (!u) throw new Error('valid url required');
  const out = { url: u, sitemaps: [], totalUrls: 0, errors: [], warnings: [] };
  const seen = new Set();
  const parse = async (smUrl, depth) => {
    if (depth > 3 || seen.has(smUrl)) return;
    seen.add(smUrl);
    let text, status;
    try { ({ text, status } = await fetchPage(smUrl)); } catch (e) { out.errors.push(`${smUrl}: fetch failed — ${e.message}`); return; }
    if (status >= 400) { out.errors.push(`${smUrl}: HTTP ${status}`); return; }
    if (!/<\?xml|<urlset|<sitemapindex/i.test(text)) { out.errors.push(`${smUrl}: not valid XML sitemap content`); return; }
    const isIndex = /<sitemapindex/i.test(text);
    const locs = [...text.matchAll(/<loc>\s*([^<]+)\s*<\/loc>/gi)].map(m => m[1].trim());
    if (isIndex) {
      out.sitemaps.push({ url: smUrl, type: 'index', children: locs.length });
      for (const l of locs.slice(0, 50)) await parse(l, depth + 1);
    } else {
      const urls = locs.filter(l => /^https?:/.test(l)).length;
      out.totalUrls += urls;
      out.sitemaps.push({ url: smUrl, type: 'urlset', urls });
      if (urls > 50000) out.errors.push(`${smUrl}: exceeds the 50,000 URL limit (${urls})`);
      if (!locs.length) out.warnings.push(`${smUrl}: no URLs found`);
    }
  };
  await parse(u, 0);
  return out;
}

// ---------- redirect / headers / canonical (bulk) ----------
export async function redirectCheck({ urls }) {
  const list = (Array.isArray(urls) ? urls : [urls]).map(normUrl).filter(Boolean).slice(0, 100);
  const results = [];
  for (const u of list) {
    const chain = [];
    let cur = u, loops = false, error = null;
    for (let i = 0; i < 10; i++) {
      try {
        const { res } = await fetchPage(cur, { method: 'HEAD', redirect: 'manual' });
        const loc = res.headers.get('location');
        chain.push({ url: cur, status: res.status });
        if ([301, 302, 303, 307, 308].includes(res.status) && loc) {
          const next = new URL(loc, cur).href;
          if (chain.some(c => c.url === next)) { loops = true; break; }
          cur = next;
          continue;
        }
        break;
      } catch (e) { error = e.message; break; }
    }
    const hops = chain.length - 1;
    results.push({ input: u, chain, final: chain.at(-1)?.url || u, status: chain.at(-1)?.status, hops, loops, error, note: loops ? 'redirect LOOP' : hops > 2 ? 'long chain — leaks link equity' : error ? 'fetch error' : 'ok' });
  }
  return { results };
}

export async function headerCheck({ urls }) {
  const list = (Array.isArray(urls) ? urls : [urls]).map(normUrl).filter(Boolean).slice(0, 100);
  const results = [];
  for (const u of list) {
    try {
      const { res } = await fetchPage(u, { method: 'HEAD' });
      const h = Object.fromEntries(res.headers.entries());
      results.push({
        url: u, status: res.status, xRobotsTag: h['x-robots-tag'] || null,
        warnings: [
          h['x-robots-tag']?.includes('noindex') && 'x-robots-tag noindex — this page is DEINDEXED',
          !h['strict-transport-security'] && 'no HSTS header',
        ].filter(Boolean),
        headers: h,
      });
    } catch (e) { results.push({ url: u, error: e.message }); }
  }
  return { results };
}

export async function canonicalCheck({ urls }) {
  const list = (Array.isArray(urls) ? urls : [urls]).map(normUrl).filter(Boolean).slice(0, 100);
  const results = [];
  for (const u of list) {
    try {
      const { text } = await fetchPage(u);
      const canon = text.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)/i)?.[1]
        || text.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical/i)?.[1] || null;
      results.push({ url: u, canonical: canon, self: canon ? normUrl(canon) === u : null, note: !canon ? 'no canonical tag' : normUrl(canon) === u ? 'self-referencing — correct' : 'points elsewhere — consolidate or wrong' });
    } catch (e) { results.push({ url: u, error: e.message }); }
  }
  return { results };
}

// ---------- broken links ----------
export async function brokenLinks({ url }) {
  const u = normUrl(url);
  if (!u) throw new Error('valid url required');
  const { text, status } = await fetchPage(u);
  if (status >= 400) throw new Error(`page returned HTTP ${status}`);
  const links = [...text.matchAll(/<a\s[^>]*href=["']([^"']+)["']/gi)]
    .map(m => { try { return new URL(m[1], u).href; } catch { return null; } })
    .filter(l => l && /^https?:/.test(l));
  const unique = [...new Set(links)].slice(0, 100);
  const results = [];
  await Promise.all(unique.map(async l => {
    try {
      const { res } = await fetchPage(l, { method: 'HEAD' });
      results.push({ url: l, status: res.status, state: res.status >= 400 ? 'BROKEN' : res.status >= 300 ? 'redirect' : 'ok' });
    } catch (e) { results.push({ url: l, status: 0, state: 'BROKEN', error: e.message.slice(0, 60) }); }
  }));
  results.sort((a, b) => (b.state === 'BROKEN') - (a.state === 'BROKEN'));
  return { page: u, total: unique.length, broken: results.filter(r => r.state === 'BROKEN').length, results };
}

// ---------- hreflang ----------
export async function hreflangCheck({ url }) {
  const u = normUrl(url);
  const { text } = await fetchPage(u);
  const tags = [...text.matchAll(/<link[^>]+rel=["']alternate["'][^>]+hreflang=["']([^"']+)["'][^>]+href=["']([^"']+)["']/gi)]
    .map(m => ({ lang: m[1], href: m[2] }));
  const errors = [];
  if (!tags.length) errors.push('no hreflang annotations found');
  if (tags.length && !tags.some(t => t.lang === 'x-default')) errors.push('missing x-default entry');
  for (const t of tags) if (!/^[a-z]{2}(-[A-Za-z]{2})?$|^x-default$/.test(t.lang)) errors.push(`invalid language code: ${t.lang}`);
  return { url: u, count: tags.length, tags, errors, note: tags.length ? 'remember: every version must link back to all others (return links)' : 'no hreflang — fine for single-language sites' };
}

// ---------- llms.txt ----------
export async function llmsGen({ url }) {
  const u = normUrl(url);
  if (!u) throw new Error('valid url required');
  const origin = new URL(u).origin;
  const { text } = await fetchPage(u);
  const title = text.match(/<title[^>]*>([^<]+)/i)?.[1]?.trim() || new URL(u).hostname;
  const desc = text.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)/i)?.[1] || '';
  let urls = [];
  try {
    const sm = await fetchPage(origin + '/sitemap.xml');
    urls = [...sm.text.matchAll(/<loc>\s*([^<]+)\s*<\/loc>/gi)].map(m => m[1].trim()).filter(l => l.startsWith(origin)).slice(0, 40);
  } catch { /* sitemap optional */ }
  const name = title.split(/[|\-–—]/)[0].trim();
  const lines = [`# ${name}`, '', desc ? `> ${desc}` : `> ${name} — ${origin}`, '', '## Pages', ''];
  for (const l of urls) {
    const p = new URL(l).pathname;
    const label = p === '/' ? 'Home' : decodeURIComponent(p.replace(/\/$/, '').split('/').pop().replace(/[-_]/g, ' '));
    lines.push(`- [${label}](${l})`);
  }
  if (!urls.length) lines.push(`- [Home](${origin}/)`);
  return { llmsTxt: lines.join('\n') + '\n', found: urls.length, note: 'place this file at /llms.txt on your domain' };
}

// ---------- on-page ----------
export async function metaCheck({ urls }) {
  const list = (Array.isArray(urls) ? urls : [urls]).map(normUrl).filter(Boolean).slice(0, 50);
  const results = [];
  for (const u of list) {
    try {
      const { text } = await fetchPage(u);
      const title = text.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() || '';
      const desc = text.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)/i)?.[1]
        || text.match(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description/i)?.[1] || '';
      const tp = px(title), dp = px(desc);
      results.push({
        url: u, title, description: desc, titlePx: tp, descPx: dp,
        issues: [
          !title && 'missing title',
          tp > 580 && `title too long (${tp}px > 580px — Google will truncate)`,
          tp > 0 && tp < 200 && 'title very short — wasted space',
          !desc && 'missing meta description',
          dp > 990 && `description too long (${dp}px > 990px — will truncate)`,
          dp > 0 && dp < 400 && 'description short — could say more',
        ].filter(Boolean),
      });
    } catch (e) { results.push({ url: u, error: e.message }); }
  }
  return { results };
}

export async function serpPreview({ url, title: t, description: d }) {
  let title = t, desc = d, fetched = false;
  if (url) {
    const u = normUrl(url);
    const { text } = await fetchPage(u);
    title = title || text.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() || '';
    desc = desc || text.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)/i)?.[1] || '';
    fetched = true;
  }
  const tp = px(title), dp = px(desc);
  const truncTitle = tp > 580 ? title.slice(0, Math.max(10, Math.floor(title.length * 580 / tp))) + '…' : title;
  const truncDesc = dp > 990 ? desc.slice(0, Math.max(10, Math.floor(desc.length * 990 / dp))) + '…' : desc;
  return { title, description: desc, titlePx: tp, descPx: dp, truncTitle, truncDesc, truncated: { title: tp > 580, description: dp > 990 }, fetched };
}

export async function ogPreview({ url }) {
  const u = normUrl(url);
  const { text } = await fetchPage(u);
  const og = {};
  for (const m of text.matchAll(/<meta[^>]+(?:property|name)=["']([^"']+)["'][^>]+content=["']([^"']*)["'][^>]*>/gi)) {
    const k = m[1].toLowerCase();
    if (/^(og:|twitter:)/.test(k)) og[k] = m[2];
  }
  for (const m of text.matchAll(/<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']([^"']+)["'][^>]*>/gi)) {
    const k = m[2].toLowerCase();
    if (/^(og:|twitter:)/.test(k) && !og[k]) og[k] = m[1];
  }
  const missing = ['og:title', 'og:description', 'og:image', 'og:url', 'twitter:card'].filter(k => !og[k]);
  return { url: u, tags: og, missing, note: missing.length ? `missing: ${missing.join(', ')}` : 'all key social tags present' };
}

export async function headingAnalyze({ url }) {
  const u = normUrl(url);
  const { text } = await fetchPage(u);
  const hs = [...text.matchAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi)]
    .map(m => ({ level: +m[1], text: strip(m[2]).trim().slice(0, 120) }))
    .filter(h => h.text);
  const h1s = hs.filter(h => h.level === 1);
  const issues = [];
  if (!h1s.length) issues.push('no H1 on the page');
  if (h1s.length > 1) issues.push(`${h1s.length} H1s — should be exactly one`);
  for (let i = 1; i < hs.length; i++) if (hs[i].level - hs[i - 1].level > 1) issues.push(`skipped level: H${hs[i - 1].level} → H${hs[i].level} ("${hs[i].text.slice(0, 40)}")`);
  return { url: u, headings: hs, count: hs.length, issues };
}

export async function altCheck({ url }) {
  const u = normUrl(url);
  const { text } = await fetchPage(u);
  const imgs = [...text.matchAll(/<img\s[^>]*>/gi)].map(m => m[0]).map(tag => {
    const src = tag.match(/src=["']([^"']+)/i)?.[1] || '';
    const alt = tag.match(/alt=["']([^"']*)["']/i);
    return { src: src.slice(0, 120), alt: alt ? alt[1] : null };
  }).filter(i => i.src && !i.src.startsWith('data:'));
  const isFilename = a => /^[\w.-]+\.(jpe?g|png|webp|gif|svg)$/i.test((a || '').trim());
  const images = imgs.map(i => ({
    ...i,
    problem: i.alt === null ? 'missing alt attribute' : i.alt.trim() === '' ? 'empty alt' : isFilename(i.alt) ? 'alt is a filename' : null,
  }));
  return { url: u, total: imgs.length, problems: images.filter(i => i.problem).length, images };
}

export async function wordCount({ url, text: input }) {
  let text = input;
  if (url) { const { text: html } = await fetchPage(normUrl(url)); text = strip(html); }
  text = String(text || '').replace(/\s+/g, ' ').trim();
  const words = text ? text.split(' ').filter(Boolean).length : 0;
  const sentences = Math.max((text.match(/[.!?]+(\s|$)/g) || []).length, 1);
  return { words, characters: text.length, charactersNoSpaces: text.replace(/\s/g, '').length, sentences, readingTimeMin: +(words / 220).toFixed(1), speakingTimeMin: +(words / 130).toFixed(1) };
}

export async function readability({ url, text: input }) {
  let text = input;
  if (url) { const { text: html } = await fetchPage(normUrl(url)); text = strip(html); }
  text = String(text || '').replace(/\s+/g, ' ').trim();
  const words = text.split(' ').filter(Boolean);
  const sentences = Math.max((text.match(/[.!?]+(\s|$)/g) || []).length, 1);
  const syl = w => Math.max((w.toLowerCase().replace(/[^a-z]/g, '').match(/[aeiouy]+/g) || []).length, 1);
  const syllables = words.reduce((n, w) => n + syl(w), 0);
  const complex = words.filter(w => syl(w) >= 3).length;
  const W = Math.max(words.length, 1);
  const flesch = +(206.835 - 1.015 * (W / sentences) - 84.6 * (syllables / W)).toFixed(1);
  const fkGrade = +(0.39 * (W / sentences) + 11.8 * (syllables / W) - 15.59).toFixed(1);
  const gunning = +(0.4 * ((W / sentences) + 100 * (complex / W))).toFixed(1);
  return {
    words: W, sentences, flesch, fkGrade, gunningFog: gunning,
    grade: flesch >= 70 ? 'easy — good for the web' : flesch >= 50 ? 'fairly difficult — acceptable' : 'difficult — simplify your sentences',
  };
}

export async function keywordDensity({ url }) {
  const u = normUrl(url);
  const { text: html } = await fetchPage(u);
  const text = strip(html).toLowerCase().replace(/[^a-z0-9\s'-]/g, ' ').replace(/\s+/g, ' ').trim();
  const stop = new Set('the a an and or but in on at to for of with is are was were be been it its this that these those you your we our they their i he she as by from not no do does have has will would can could'.split(' '));
  const words = text.split(' ').filter(w => w.length > 1 && !stop.has(w));
  const count = arr => { const f = {}; arr.forEach(w => { f[w] = (f[w] || 0) + 1; }); return f; };
  const one = count(words);
  const two = count(words.slice(0, -1).map((w, i) => w + ' ' + words[i + 1]));
  const three = count(words.slice(0, -2).map((w, i) => `${w} ${words[i + 1]} ${words[i + 2]}`));
  const top = (f, n) => Object.entries(f).sort((a, b) => b[1] - a[1]).slice(0, n).map(([phrase, c]) => ({ phrase, count: c, density: +((c / Math.max(words.length, 1)) * 100).toFixed(2) }));
  const oneTop = top(one, 15);
  return { url: u, totalWords: words.length, oneWord: oneTop, twoWord: top(two, 10), threeWord: top(three, 8), warnings: oneTop.slice(0, 5).filter(k => k.density > 3).map(k => `"${k.phrase}" at ${k.density}% — over-optimized (keep under ~2-3%)`) };
}

export async function slugGen({ titles }) {
  const list = (Array.isArray(titles) ? titles : [titles]).filter(Boolean).slice(0, 100);
  return {
    slugs: list.map(t => ({
      title: t,
      slug: String(t).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9\s-]/g, '').trim().replace(/\s+/g, '-').replace(/-+/g, '-').slice(0, 80).replace(/-$/, ''),
    })),
  };
}

// ---------- schema ----------
const SCHEMA_TEMPLATES = {
  faq: d => ({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: (d.questions || []).map(q => ({ '@type': 'Question', name: q.q, acceptedAnswer: { '@type': 'Answer', text: q.a } })) }),
  article: d => ({ '@context': 'https://schema.org', '@type': 'Article', headline: d.headline, description: d.description, author: { '@type': 'Organization', name: d.author }, datePublished: d.datePublished, image: d.image }),
  product: d => ({ '@context': 'https://schema.org', '@type': 'Product', name: d.name, description: d.description, image: d.image, offers: { '@type': 'Offer', price: d.price, priceCurrency: d.currency || 'USD', availability: 'https://schema.org/InStock' } }),
  localbusiness: d => ({ '@context': 'https://schema.org', '@type': 'LocalBusiness', name: d.name, description: d.description, url: d.url, telephone: d.phone, address: { '@type': 'PostalAddress', streetAddress: d.street, addressLocality: d.city, addressRegion: d.state, postalCode: d.zip, addressCountry: d.country } }),
  organization: d => ({ '@context': 'https://schema.org', '@type': 'Organization', name: d.name, url: d.url, logo: d.logo, sameAs: String(d.sameAs || '').split(',').map(s => s.trim()).filter(Boolean) }),
  howto: d => ({ '@context': 'https://schema.org', '@type': 'HowTo', name: d.name, step: (d.steps || []).map((s, i) => ({ '@type': 'HowToStep', position: i + 1, text: s })) }),
};

export async function schemaGen({ type, data = {} }) {
  const tpl = SCHEMA_TEMPLATES[String(type || '').toLowerCase()];
  if (!tpl) throw new Error(`unknown type — use: ${Object.keys(SCHEMA_TEMPLATES).join(', ')}`);
  return { jsonld: JSON.stringify(tpl(data), null, 2), note: 'paste inside <script type="application/ld+json">…</script> in your page <head>' };
}

const REQUIRED_PROPS = { Article: ['headline'], FAQPage: ['mainEntity'], Product: ['name', 'offers'], LocalBusiness: ['name', 'address'], Organization: ['name'], HowTo: ['name', 'step'], BreadcrumbList: ['itemListElement'] };

export async function schemaValidate({ url }) {
  const u = normUrl(url);
  const { text } = await fetchPage(u);
  const blocks = [...text.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]);
  const results = [];
  for (const b of blocks) {
    try {
      const data = JSON.parse(b);
      const items = [...(Array.isArray(data) ? data : [data]), ...(data['@graph'] || [])];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        for (const t of [].concat(item['@type'] || 'unknown')) {
          const missing = (REQUIRED_PROPS[t] || []).filter(p => !item[p]);
          results.push({ type: t, valid: !missing.length, missing, note: missing.length ? `missing required: ${missing.join(', ')}` : REQUIRED_PROPS[t] ? 'valid — eligible for rich results' : 'no required-property rules for this type' });
        }
      }
    } catch (e) { results.push({ type: 'parse-error', valid: false, note: 'invalid JSON — ' + e.message.slice(0, 80) }); }
  }
  return { url: u, blocks: blocks.length, results };
}

// ---------- AI tools ----------
const parseJson = res => {
  const out = typeof res === 'string' ? res : res?.text || '';
  try { return JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)); } catch { return { raw: out }; }
};

export async function kwCluster({ keywords }) {
  const list = String(keywords || '').split('\n').map(k => k.trim()).filter(Boolean).slice(0, 200);
  if (list.length < 2) throw new Error('paste at least 2 keywords, one per line');
  const out = await askText(`Group these keywords into clusters where each cluster can be targeted by ONE article. Return JSON only: {"clusters":[{"name":"cluster name","primary":"best primary keyword","keywords":["..."]}]}\n\nKeywords:\n${list.join('\n')}`, { system: 'You are an SEO expert. The current year is ' + new Date().getFullYear() + ' — use it in titles where a year helps. Return only valid JSON.' });
  return parseJson(out);
}

export async function topicalMap({ topic }) {
  if (!topic) throw new Error('topic required');
  const out = await askText(`Create an SEO topical map for "${topic}". Return JSON only: {"pillars":[{"title":"pillar page title","keyword":"primary keyword","supporting":[{"title":"supporting article title","keyword":"primary keyword"}]}]} — 3-5 pillars, 4-8 supporting articles each.`, { system: 'You are an SEO expert. The current year is ' + new Date().getFullYear() + ' — use it in titles where a year helps. Return only valid JSON.' });
  return parseJson(out);
}

export async function contentBrief({ keyword, url }) {
  if (!keyword) throw new Error('keyword required');
  const out = await askText(`Create a writer-ready SEO content brief for the keyword "${keyword}"${url ? ` for the site ${url}` : ''}. Return JSON only: {"intent":"informational|commercial|transactional","title":"suggested title tag","metaDescription":"155 char meta","outline":[{"h2":"section heading","points":["what to cover"]}],"questions":["people-also-ask questions"],"entities":["concepts/entities to mention"],"targetWords":2000}`, { system: 'You are an SEO expert. The current year is ' + new Date().getFullYear() + ' — use it in titles where a year helps. Return only valid JSON.' });
  return parseJson(out);
}

export async function metaDescGen({ url, keyword }) {
  let context = '';
  if (url) { const { text } = await fetchPage(normUrl(url)); context = strip(text).slice(0, 1500); }
  const out = await askText(`Write 5 meta descriptions${keyword ? ` targeting the keyword "${keyword}"` : ''}${context ? ` for this page content:\n${context}` : ''}. Each under 155 characters, compelling, keyword naturally included. Return JSON only: {"descriptions":["..."]}`, { system: 'You are an SEO copywriter. Return only valid JSON.' });
  return parseJson(out);
}

export const TOOLS = {
  'robots-test': { fn: robotsTest, label: 'Robots.txt Tester', cat: 'technical', desc: 'Fetch any site\'s robots.txt, validate it, and test whether a URL is blocked for Googlebot, Bingbot, or an AI crawler.', input: 'url', extra: 'ua' },
  'robots-gen': { fn: robotsGen, label: 'Robots.txt Generator', cat: 'technical', desc: 'Build a valid robots.txt from presets, including rules for the AI crawlers.', input: 'gen' },
  'sitemap-validate': { fn: sitemapValidate, label: 'XML Sitemap Validator', cat: 'technical', desc: 'Fetch a sitemap, follow its index files, and check every URL, tag, and limit against the protocol.', input: 'url', placeholder: 'example.com/sitemap.xml' },
  'redirect-check': { fn: redirectCheck, label: 'Bulk Redirect Checker', cat: 'technical', desc: 'Trace the full redirect chain for one URL or a whole list, and find the chains and loops that leak link equity.', input: 'urls' },
  'broken-links': { fn: brokenLinks, label: 'Broken Link Checker', cat: 'technical', desc: 'Crawl every link on a page and report which ones are dead, redirected, or blocked.', input: 'url' },
  'headers': { fn: headerCheck, label: 'Bulk HTTP Header Checker', cat: 'technical', desc: 'Inspect response headers of any URL, including caching, security, and the x-robots-tag that quietly deindexes pages.', input: 'urls' },
  'hreflang': { fn: hreflangCheck, label: 'Hreflang Checker', cat: 'technical', desc: 'Validate the hreflang annotations on a page, including return links, language codes, and the x-default.', input: 'url' },
  'canonical': { fn: canonicalCheck, label: 'Bulk Canonical Tag Checker', cat: 'technical', desc: 'Check the canonical URL on one page or a list of them — self-references, mismatches, and chains.', input: 'urls' },
  'llms-gen': { fn: llmsGen, label: 'llms.txt Generator', cat: 'technical', desc: 'Generate an llms.txt from your sitemap so AI assistants can read your site the way you intend.', input: 'url' },
  'serp-preview': { fn: serpPreview, label: 'SERP Preview', cat: 'onpage', desc: 'See exactly how a page appears in Google, measured in pixels the way Google truncates it.', input: 'url-or-text' },
  'meta-check': { fn: metaCheck, label: 'Bulk Meta Tag Checker', cat: 'onpage', desc: 'Pull the meta tags from any page or list, and score every title and description against what Google shows.', input: 'urls' },
  'og-preview': { fn: ogPreview, label: 'Open Graph Preview', cat: 'onpage', desc: 'Fetch a page\'s social tags and preview the card it produces on Facebook, X, LinkedIn, and WhatsApp.', input: 'url' },
  'headings': { fn: headingAnalyze, label: 'Heading Analyzer', cat: 'onpage', desc: 'Pull the heading outline from any URL and find missing H1s, skipped levels, and empty headings.', input: 'url' },
  'alt-check': { fn: altCheck, label: 'Image Alt Text Checker', cat: 'onpage', desc: 'List every image on a page with its alt text — find missing, empty, or filename-only alts.', input: 'url' },
  'word-count': { fn: wordCount, label: 'Word Counter', cat: 'content', desc: 'Count words, characters, sentences, and reading time — in your text or on any published page.', input: 'url-or-text' },
  'readability': { fn: readability, label: 'Readability Analyzer', cat: 'content', desc: 'Score any text or URL on Flesch-Kincaid and other formulas.', input: 'url-or-text' },
  'density': { fn: keywordDensity, label: 'Keyword Density Checker', cat: 'content', desc: 'Analyze one-, two-, and three-word phrase frequency on any URL — spot over-optimization.', input: 'url' },
  'slug-gen': { fn: slugGen, label: 'Bulk URL Slug Generator', cat: 'onpage', desc: 'Turn any title into a clean URL slug, one at a time or a whole list at once.', input: 'textlist' },
  'schema-gen': { fn: schemaGen, label: 'Schema Markup Generator', cat: 'schema', desc: 'Generate valid JSON-LD for articles, products, FAQs, how-tos, local businesses, and organizations.', input: 'schema' },
  'schema-validate': { fn: schemaValidate, label: 'Structured Data Validator', cat: 'schema', desc: 'Pull the JSON-LD from any URL and check it for the required properties each rich result needs.', input: 'url' },
  'kw-cluster': { fn: kwCluster, label: 'AI Keyword Clustering Tool', cat: 'keyword', desc: 'Paste a keyword list and group it into the clusters a single article can rank for.', input: 'textlist', ai: true },
  'topical-map': { fn: topicalMap, label: 'AI Topical Map Generator', cat: 'keyword', desc: 'Turn one seed topic into a full topical map of pillars and supporting articles.', input: 'text', ai: true, placeholder: 'e.g. antivirus software' },
  'content-brief': { fn: contentBrief, label: 'AI Content Brief Generator', cat: 'keyword', desc: 'Turn a target keyword into a writer-ready brief: intent, outline, entities, questions.', input: 'text', ai: true, placeholder: 'e.g. best antivirus for small business' },
  'meta-desc': { fn: metaDescGen, label: 'AI Meta Description Generator', cat: 'keyword', desc: 'Write five meta descriptions for any URL, each inside Google\'s pixel limit.', input: 'url-plus-keyword', ai: true },
};
