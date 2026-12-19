// server/onpage.mjs — pro-grade on-page audit: ~30 weighted checks → /100.
// Free endpoint returns score + top issues; the $99.99 "audit" SKU unlocks the
// full report + prioritized fix list (concierge fix support included).
import * as cheerio from 'cheerio';

const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' };

async function fetchText(url) {
  const t0 = Date.now();
  const res = await fetch(url, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(20000) });
  const html = await res.text();
  return { res, html, ms: Date.now() - t0 };
}

// ecom: the homepage audit can't see catalog-scale problems — sample real
// product/category pages and return the per-page issues as fix-plan items.
// Sources URLs from sitemap.xml (child sitemaps too), falls back to links on
// the homepage. Returns [{page, label, fix}] — one row per page × issue.
export async function sampleCatalog(origin, max = 6) {
  const PRODUCTISH = /\/(products?|collections?|categor[a-z]*|items?|shop|store|p|dp|sku)[\/.]/i;
  const urls = new Set();
  const locsOf = txt => [...txt.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map(m => m[1].trim());
  try {
    const r = await fetch(`${origin}/sitemap.xml`, { headers: UA, signal: AbortSignal.timeout(8000) });
    if (r.ok) {
      let locs = locsOf(await r.text());
      for (const child of locs.filter(u => /\.xml/i.test(u) && /sitemap/i.test(u)).slice(0, 2)) {
        const rr = await fetch(child, { headers: UA, signal: AbortSignal.timeout(8000) }).catch(() => null);
        if (rr?.ok) locs = locs.concat(locsOf(await rr.text()));
      }
      for (const u of locs) { try { if (PRODUCTISH.test(new URL(u).pathname)) urls.add(u); } catch {} }
    }
  } catch {}
  if (!urls.size) {
    try {
      const { html } = await fetchText(origin);
      const o = new URL(origin);
      for (const m of html.matchAll(/href=["']([^"'#]+)["']/g)) {
        try { const u = new URL(m[1], o); if (u.origin === o.origin && PRODUCTISH.test(u.pathname)) urls.add(u.href); } catch {}
      }
    } catch {}
  }
  const list = [...urls];
  if (!list.length) return [];
  const picked = [];                                  // spread across the catalog, not just the head
  for (let i = 0; i < Math.min(max, list.length); i++) picked.push(list[Math.floor(i * list.length / max)]);
  const issues = [];
  for (const u of picked) {
    try {
      const { html } = await fetchText(u);
      const page = new URL(u).pathname.slice(0, 60);
      const checks = [
        ['Product schema (JSON-LD)', /"@type"\s*:\s*"Product"/i.test(html),
         'Add JSON-LD Product markup — name, price, availability, aggregateRating. Product pages without it lose rich results and AI shopping citations.'],
        ['unique title tag', /<title[^>]*>\s*[^<]{10,}/i.test(html),
         'Give this page a unique, descriptive <title> (product name + differentiator + brand).'],
        ['meta description', /<meta[^>]+name=["']description["'][^>]*content=["'][^"']{40,}/i.test(html),
         'Add a benefit-led meta description (~140 chars) — it is the snippet Google and AI answers quote.'],
        ['single H1 naming the product', (html.match(/<h1[\s>]/gi) || []).length === 1,
         'Exactly one <h1> that names the product — not a generic heading or several competing h1s.'],
      ];
      for (const [label, ok, fix] of checks) if (!ok) issues.push({ page, label, fix });
    } catch {}
  }
  return issues;
}

export async function auditSite(inputUrl) {
  const url = inputUrl.startsWith('http') ? inputUrl : `https://${inputUrl}`;
  const checks = [];
  const issues = []; // element-level evidence: {sev,check,page,element,fix}
  const issue = (sev, check, page, element, fix) =>
    issues.push({ sev, check, page: page || null, element: element || null, fix });
  const add = (group, label, points, status, detail, fix) =>
    checks.push({ group, label, points, status, got: status === 'pass' ? points : status === 'warn' ? Math.round(points / 2) : 0, detail, fix });

  // ── fetch homepage ──
  let home;
  try { home = await fetchText(url); }
  catch (e) {
    return { error: `couldn't fetch ${url}: ${String(e.message || e).slice(0, 120)}` };
  }
  const { html, ms } = home;
  const $ = cheerio.load(html);
  const finalUrl = new URL(home.res.url || url);
  const domain = finalUrl.hostname;
  const bytes = Buffer.byteLength(html);
  const links = $('a[href]').map((_, el) => $(el).attr('href')).get();
  const internal = [...new Set(links.filter(h => h && !h.startsWith('mailto') && !h.startsWith('tel') && (h.startsWith('/') || h.includes(domain))))];

  // PageSpeed Insights runs in parallel with our own checks (free API, key optional)
  const psiPromise = fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(finalUrl.href)}&strategy=mobile&category=performance&category=seo${process.env.PSI_API_KEY ? `&key=${process.env.PSI_API_KEY}` : ''}`, { signal: AbortSignal.timeout(30000) })
    .then(r => r.ok ? r.json() : null).catch(() => null);

  // deep probes run in parallel too — redirect chain, 404 behavior, www/apex
  // canonicalization, sitemap + sampled page titles for duplication
  const auxPromise = (async () => {
    const out = { httpsRedirect: null, notFound: null, canonical: null, sitemapLoc: [], titles: [], lastmod: 0,
                  pages: [], brokenImgs: null, brokenOut: null, brokenImgSrcs: [], brokenOutUrls: [] };
    try {
      const r = await fetch(`${finalUrl.origin}/sitemap.xml`, { signal: AbortSignal.timeout(8000) });
      if (r.ok) {
        const body = await r.text();
        out.sitemapLoc = [...body.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
        out.lastmod = (body.match(/<lastmod>/g) || []).length;
      }
    } catch {}
    const alt = domain.startsWith('www.') ? domain.slice(4) : `www.${domain}`;
    // no sitemap → sample the site's own internal links instead
    const sampleUrls = out.sitemapLoc.length ? out.sitemapLoc.slice(0, 8)
      : internal.filter(h => h.startsWith('/')).slice(0, 6).map(h => finalUrl.origin + h);
    const probes = await Promise.allSettled([
      fetch(`http://${domain}/`, { redirect: 'follow', signal: AbortSignal.timeout(8000) }),
      fetch(`${finalUrl.origin}/rv-nonexistent-${Math.random().toString(36).slice(2, 8)}`, { signal: AbortSignal.timeout(8000) }),
      fetch(`${finalUrl.protocol}//${alt}/`, { redirect: 'follow', signal: AbortSignal.timeout(8000) }),
      ...sampleUrls.map(u => fetch(u, { signal: AbortSignal.timeout(8000) })),
    ]);
    const [rdr, nf, altRes, ...pages] = probes;
    if (rdr.status === 'fulfilled') out.httpsRedirect = /^https:/.test(rdr.value.url);
    if (nf.status === 'fulfilled') out.notFound = nf.value.status;
    if (altRes.status === 'fulfilled') out.canonical = new URL(altRes.value.url).hostname.replace(/^www\./, '') === domain.replace(/^www\./, '');
    for (const [pi, p] of pages.entries()) {
      const pageUrl = sampleUrls[pi] || null;
      if (p.status !== 'fulfilled' || !p.value.ok) { out.pages.push({ url: pageUrl, status: p.status === 'fulfilled' ? p.value.status : 0 }); continue; }
      const body = await p.value.text();
      const t = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim();
      const words = (body.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, ' ').match(/\S+/g) || []).length;
      const im = body.match(/<img\b[^>]*>/gi) || [];
      out.pages.push({
        url: pageUrl,
        status: p.value.status, title: t || null,
        metaDesc: /<meta[^>]+name=["']description["'][^>]+content=["'][^"']{20,}/i.test(body),
        metaDescText: (body.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)/i) || [])[1]?.trim() || null,
        h1: (body.match(/<h1[\s>]/gi) || []).length,
        canonical: /<link[^>]+rel=["']canonical["']/i.test(body),
        noindex: /<meta[^>]+name=["']robots["'][^>]+content=["'][^"']*noindex/i.test(body),
        ogTags: (body.match(/<meta[^>]+property=["']og:/gi) || []).length,
        schema: /<script[^>]+type=["']application\/ld\+json/i.test(body),
        words, thin: words < 150,
        altPct: im.length ? Math.round(im.filter(t2 => /\salt=["'][^"']+/.test(t2)).length / im.length * 100) : null,
      });
      if (t) out.titles.push(t);
    }
    // sampled asset/link health — Semrush/Ahrefs flag these; both fixable
    const imgs = $('img').map((_, el) => $(el).attr('src')).get().filter(s => s && /^https?:\/\//.test(s)).slice(0, 5);
    if (imgs.length) {
      const rs = await Promise.allSettled(imgs.map(u => fetch(u, { method: 'HEAD', signal: AbortSignal.timeout(6000) })));
      out.brokenImgs = rs.filter(r => r.status !== 'fulfilled' || r.value.status >= 400).length;
      out.brokenImgSrcs = imgs.filter((_, i) => rs[i].status !== 'fulfilled' || rs[i].value.status >= 400);
      out.imgsSampled = imgs.length;
    }
    const outLinks = links.filter(h => /^https:\/\//.test(h)).slice(0, 4);
    if (outLinks.length) {
      const rs = await Promise.allSettled(outLinks.map(u => fetch(u, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(6000) })));
      out.brokenOut = rs.filter(r => r.status !== 'fulfilled' || r.value.status >= 400).length;
      out.brokenOutUrls = outLinks.filter((_, i) => rs[i].status !== 'fulfilled' || rs[i].value.status >= 400);
      out.outSampled = outLinks.length;
    }
    return out;
  })();

  // ── technical ──
  const title = ($('title').first().text() || '').trim();
  add('technical', 'Title tag', 6, title ? (title.length >= 30 && title.length <= 65 ? 'pass' : 'warn') : 'fail',
    title ? `"${title.slice(0, 70)}" (${title.length} chars)` : 'missing',
    title ? 'Keep titles 30–65 chars with the main keyword near the front.' : 'Add a <title> tag — it\'s the single most important on-page element.');
  const desc = ($('meta[name="description"]').attr('content') || '').trim();
  add('technical', 'Meta description', 6, desc ? (desc.length >= 120 && desc.length <= 165 ? 'pass' : 'warn') : 'fail',
    desc ? `${desc.length} chars` : 'missing',
    'Write a 120–165 char description that answers "why click this result".');
  add('technical', 'Viewport / mobile', 3, $('meta[name="viewport"]').length ? 'pass' : 'fail',
    $('meta[name="viewport"]').length ? 'present' : 'missing', 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.');
  add('technical', 'Charset declared', 2, /<meta[^>]+charset/i.test(html) ? 'pass' : 'warn',
    /<meta[^>]+charset/i.test(html) ? 'declared' : 'not found', 'Declare <meta charset="utf-8"> early in <head>.');
  add('technical', 'Canonical URL', 4, $('link[rel="canonical"]').length ? 'pass' : 'warn',
    $('link[rel="canonical"]').attr('href') || 'missing', 'Add <link rel="canonical"> to prevent duplicate-content dilution.');
  const ldBlocks = $('script[type="application/ld+json"]').map((_, el) => $(el).text()).get();
  const ldBad = ldBlocks.filter(t => { try { JSON.parse(t); return false; } catch { return true; } }).length;
  const ldTypes = ldBlocks.map(t => {
    try { const j = JSON.parse(t); return [j['@type']].flat().concat(j['@graph']?.map(g => g['@type']) || []); } catch { return []; }
  }).flat();
  if (ldBlocks.length)
    add('technical', 'Structured data valid', 3, ldBad === 0 ? 'pass' : 'fail',
      `${ldBad}/${ldBlocks.length} JSON-LD blocks won't parse`,
      'Malformed JSON-LD is ignored entirely — validate every schema block (common culprits: trailing commas, unescaped quotes).');
  add('technical', 'og:image set', 2, $('meta[property="og:image"]').length ? 'pass' : 'warn',
    $('meta[property="og:image"]').attr('content')?.slice(0, 60) || 'missing',
    'Set og:image — the one tag that decides whether a shared link shows a picture or a blank card.');
  const hasOrg = ldTypes.some(t => /organization|localbusiness|store|corporation/i.test(t || ''));
  add('technical', 'Schema (JSON-LD)', 5, hasOrg ? 'pass' : ldTypes.length ? 'warn' : 'fail',
    ldTypes.length ? `found: ${ldTypes.slice(0, 4).join(', ')}` : 'none',
    'Add Organization/LocalBusiness JSON-LD with name, url, logo, sameAs — it\'s how Google + AI answers identify your entity.');
  const robotsMeta = ($('meta[name="robots"]').attr('content') || '').toLowerCase();
  add('technical', 'Indexable (robots meta)', 2, /noindex/.test(robotsMeta) ? 'fail' : 'pass',
    robotsMeta || 'default index', 'Remove noindex unless this page should be hidden from Google.');
  let robotsTxt = null, sitemapOk = null;
  try { robotsTxt = (await fetch(`${finalUrl.origin}/robots.txt`, { signal: AbortSignal.timeout(8000) })).ok; } catch {}
  try {
    const r = await fetch(`${finalUrl.origin}/sitemap.xml`, { signal: AbortSignal.timeout(8000) });
    sitemapOk = r.ok && /urlset|sitemapindex/i.test((await r.text()).slice(0, 2000));
  } catch {}
  add('technical', 'robots.txt', 2, robotsTxt ? 'pass' : 'warn', robotsTxt ? 'reachable' : 'missing', 'Publish a robots.txt — even a minimal one helps crawlers.');
  add('technical', 'XML sitemap', 4, sitemapOk ? 'pass' : 'fail', sitemapOk ? 'found' : 'missing/unreadable', 'Generate sitemap.xml and submit it in Google Search Console.');
  const og = $('meta[property^="og:"]').length;
  add('technical', 'Open Graph tags', 3, og >= 4 ? 'pass' : og ? 'warn' : 'fail', `${og} og:* tags`,
    'Add og:title, og:description, og:image, og:url — controls how links look when shared.');
  ['og:title', 'og:description', 'og:image', 'og:url'].filter(p => !$(`meta[property="${p}"]`).length)
    .forEach(p => issue('warn', 'Open Graph tags', finalUrl.href, `missing <meta property="${p}">`, 'add the tag — shared links render without it'));
  add('technical', 'Twitter card', 1, $('meta[name="twitter:card"]').length ? 'pass' : 'warn',
    $('meta[name="twitter:card"]').attr('content') || 'missing', 'Add twitter:card meta for X/Twitter link previews.');
  add('technical', 'Favicon', 2, $('link[rel*="icon"]').length ? 'pass' : 'warn', $('link[rel*="icon"]').length ? 'present' : 'missing', 'Add a favicon — shows in tabs and SERP on some surfaces.');
  add('technical', 'HTML lang attribute', 2, $('html').attr('lang') ? 'pass' : 'warn', $('html').attr('lang') || 'missing', 'Set <html lang="en"> for accessibility + locale signals.');
  const hreflangs = $('link[rel="alternate"][hreflang]').length;
  add('technical', 'hreflang (multi-locale)', 1, hreflangs ? 'pass' : 'warn',
    hreflangs ? `${hreflangs} alternates` : 'none — fine for single-language sites',
    'Only needed for multi-language/region sites — add hreflang alternates if you serve more than one market.');
  const headHtml = html.slice(0, html.search(/<\/head>/i) > 0 ? html.search(/<\/head>/i) : 40000);
  const syncScripts = (headHtml.match(/<script\b(?![^>]*\b(?:async|defer|type=["']application\/ld))[^>]*src=/gi) || []).length;
  const cssLinks = (headHtml.match(/<link[^>]+rel=["']stylesheet/gi) || []).length;
  add('technical', 'Render-blocking resources', 3, syncScripts + cssLinks <= 4 ? 'pass' : syncScripts + cssLinks <= 8 ? 'warn' : 'fail',
    `${syncScripts} sync scripts + ${cssLinks} stylesheets in <head>`,
    'Defer/async non-critical scripts and inline critical CSS — head blocking directly delays LCP.');
  [...headHtml.matchAll(/<script\b(?![^>]*\b(?:async|defer))[^>]*src=["']([^"']+)/gi)].slice(0, 5)
    .forEach(m => issue('warn', 'Render-blocking resources', finalUrl.href, `<script src="${m[1].slice(-60)}">`, 'add defer or async'));

  // ── content ──
  const h1s = $('h1').map((_, el) => $(el).text().trim()).get().filter(Boolean);
  add('content', 'H1 present', 5, h1s.length ? 'pass' : 'fail', h1s[0] ? `"${h1s[0].slice(0, 60)}"` : 'none', 'Every page needs exactly one descriptive H1 containing the primary keyword.');
  add('content', 'Single H1', 2, h1s.length === 1 ? 'pass' : h1s.length > 1 ? 'warn' : 'fail', `${h1s.length} H1s`, 'Keep one H1 per page; use H2s for sections.');
  const h2count = $('h2').length;
  add('content', 'H2 section structure', 3, h2count >= 2 ? 'pass' : h2count === 1 ? 'warn' : 'fail', `${h2count} H2s`, 'Break content into H2 sections — helps ranking and AI extraction.');
  const words = ($('body').text() || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean).length;
  add('content', 'Content depth', 5, words >= 600 ? 'pass' : words >= 300 ? 'warn' : 'fail', `~${words} words`,
    'Homepage should carry ≥600 words of real copy — thin pages rarely rank or get cited.');
  const titleOverlap = title && h1s[0] && h1s[0].toLowerCase().split(' ').filter(w => w.length > 3 && title.toLowerCase().includes(w)).length;
  add('content', 'H1/title keyword alignment', 3, titleOverlap >= 2 ? 'pass' : 'warn',
    titleOverlap ? `${titleOverlap} shared terms` : 'no overlap detected', 'Make H1 and title target the same primary phrase.');
  const imgs = $('img'), imgsNoAltEls = imgs.filter((_, el) => !$(el).attr('alt') || !$(el).attr('alt').trim());
  const imgsNoAlt = imgsNoAltEls.length;
  const noAltSrcs = imgsNoAltEls.map((_, el) => $(el).attr('src') || $(el).attr('data-src') || '?').get().slice(0, 12);
  const altPct = imgs.length ? Math.round((imgs.length - imgsNoAlt) / imgs.length * 100) : 100;
  add('content', 'Image alt coverage', 4, altPct >= 90 ? 'pass' : altPct >= 60 ? 'warn' : 'fail', `${altPct}% of ${imgs.length} images`,
    'Write descriptive alt text — image search + accessibility + entity context.');
  if (imgsNoAlt) noAltSrcs.forEach(src => issue('fail', 'Image alt coverage', finalUrl.href, `img ${String(src).split('?')[0].slice(-60)}`, 'add a descriptive alt attribute'));
  const alts = imgs.map((_, el) => ($(el).attr('alt') || '').trim()).get().filter(Boolean);
  const lazyAlts = alts.filter(a => /\.(jpe?g|png|webp|gif|svg|avif)(\?\S*)?$/i.test(a) || /^(image|img|photo|picture|logo|icon|banner|graphic)\d*$/i.test(a)).length;
  add('content', 'Alt text quality', 3, !alts.length ? 'warn' : lazyAlts / alts.length <= 0.1 ? 'pass' : 'warn',
    alts.length ? `${lazyAlts}/${alts.length} filename-style alts` : 'no alts to score',
    '"img_4021.jpg" tells Google nothing — describe what the image shows, in words a buyer would search.');
  const noDimsEls = imgs.filter((_, el) => !($(el).attr('width') && $(el).attr('height')) && !$(el).attr('style')?.match(/aspect-ratio|width.*height/));
  const noDims = noDimsEls.length;
  if (noDims) noDimsEls.map((_, el) => $(el).attr('src') || '?').get().slice(0, 8)
    .forEach(src => issue('warn', 'Image dimensions set (CLS)', finalUrl.href, `img ${String(src).split('?')[0].slice(-60)}`, 'set width + height (or aspect-ratio)'));
  add('content', 'Image dimensions set (CLS)', 3, !imgs.length ? 'pass' : noDims === 0 ? 'pass' : noDims / imgs.length <= 0.3 ? 'warn' : 'fail',
    imgs.length ? `${noDims}/${imgs.length} missing width/height` : 'no images',
    'Set width+height (or aspect-ratio) on images — layout shift is a Core Web Vital.');
  const lazyImgs = imgs.filter((_, el) => $(el).attr('loading') === 'lazy').length;
  if (imgs.length > 4) add('content', 'Lazy-loaded images', 1, lazyImgs / imgs.length >= 0.5 ? 'pass' : 'warn',
    `${lazyImgs}/${imgs.length} lazy`, 'Add loading="lazy" to below-the-fold images — free speed win.');
  const heads = $('h1,h2,h3,h4,h5,h6').map((_, el) => +el.tagName[1]).get();
  let skips = 0;
  for (let i = 1; i < heads.length; i++) if (heads[i] > heads[i - 1] + 1) skips++;
  add('content', 'Heading hierarchy', 3, heads.length && skips === 0 ? 'pass' : skips ? 'warn' : 'fail',
    heads.length ? `${skips} level skips (e.g. H${heads.find((h, i) => i && h > heads[i - 1] + 1) || '?'} jumps)` : 'no headings',
    'Don\'t jump H1→H3 — heading levels are the outline AI + screen readers navigate by.');
  const media = $('video, audio, iframe[src*="youtube"], iframe[src*="vimeo"]').length;
  add('content', 'Media richness', 2, media ? 'pass' : 'warn', media ? `${media} embedded media` : 'text+images only',
    'Video/audio embeds lift dwell time — even one product or explainer video helps.');
  const textLen = words;
  add('content', 'Intro paragraph above the fold', 3, textLen >= 60 ? 'pass' : 'warn', `~${textLen} words total`, 'Lead with 1–2 sentences saying what you do, for whom, where — humans and AI both extract this.');

  // ── links ── (links/internal computed above, before the parallel probes)
  const external = [...new Set(links.filter(h => /^https?:\/\//.test(h) && !h.includes(domain)))];
  add('links', 'Internal links', 4, internal.length >= 10 ? 'pass' : internal.length >= 5 ? 'warn' : 'fail', `${internal.length} internal links`,
    'Link to your key pages from the homepage — distributes authority and aids crawling.');
  add('links', 'Outbound links', 2, external.length ? 'pass' : 'warn', `${external.length} external`,
    'Linking to authoritative sources is a positive relevance signal.');
  const socials = external.filter(h => /facebook|twitter|x\.com|linkedin|instagram|youtube|tiktok/.test(h));
  add('links', 'Social profiles linked', 3, socials.length ? 'pass' : 'warn', `${socials.length} social links`,
    'Link your social profiles — brand SERP + entity verification (and matches schema sameAs).');
  // broken-link sample
  let broken = 0; const brokenUrls = [];
  const sample = internal.filter(h => h.startsWith('/')).slice(0, 8);
  await Promise.all(sample.map(async p => {
    try { const r = await fetch(new URL(p, finalUrl.origin).href, { method: 'HEAD', headers: UA, signal: AbortSignal.timeout(8000), redirect: 'follow' }); if (r.status >= 400) { broken++; brokenUrls.push(p); } }
    catch { broken++; brokenUrls.push(p); }
  }));
  brokenUrls.forEach(u => issue('fail', 'Broken internal links (sampled)', finalUrl.href, `link → ${u}`, 'fix or 301-redirect the dead target'));
  add('links', 'Broken internal links (sampled)', 4, broken === 0 ? 'pass' : 'fail', `${broken}/${sample.length} broken`,
    'Fix or redirect broken internal links — crawl waste + bad UX.');
  const bodyText = $('body').text() || '';
  const hasEmail = /[\w.+-]+@[\w-]+\.[\w.]{2,}/.test(bodyText + html.slice(0, 20000));
  const hasPhone = /\+?\d[\d\s().-]{7,}\d/.test(bodyText);
  add('links', 'Contact / NAP info', 2, hasEmail && hasPhone ? 'pass' : hasEmail || hasPhone ? 'warn' : 'fail',
    `${hasEmail ? 'email ✓' : 'no email'} · ${hasPhone ? 'phone ✓' : 'no phone'}`,
    'Show a consistent name/address/phone — citations and local SEO depend on matching NAP everywhere.');
  const blankNoop = $('a[target="_blank"]').filter((_, el) => !/noopener/i.test($(el).attr('rel') || '')).length;
  add('links', 'Safe external links (noopener)', 2, blankNoop === 0 ? 'pass' : 'warn',
    blankNoop ? `${blankNoop} _blank links w/o noopener` : 'all _blank links safe',
    'Add rel="noopener" to target="_blank" links — tabnabbing + minor trust signal.');
  const anchorEls = $('a[href]').map((_, el) => ($(el).text() || '').trim().toLowerCase()).get().filter(t => t && t.length < 60);
  const generic = anchorEls.filter(t => /^(click here|here|read more|learn more|more|link|this|go|see more|view)$/.test(t)).length;
  if (generic) $('a[href]').filter((_, el) => /^(click here|here|read more|learn more|more|link|this|go|see more|view)$/i.test(($(el).text() || '').trim())).slice(0, 8).get()
    .forEach(el => issue('warn', 'Descriptive anchor text', finalUrl.href, `"${$(el).text().trim().slice(0, 30)}" → ${$(el).attr('href')}`, 'anchor should describe the destination'));
  add('links', 'Descriptive anchor text', 2, !anchorEls.length ? 'warn' : generic / anchorEls.length <= 0.1 ? 'pass' : 'warn',
    anchorEls.length ? `${generic}/${anchorEls.length} generic anchors ("click here")` : 'no anchors',
    'Anchors should describe the destination — "see pricing" beats "click here" for users and crawlers.');

  // ── performance ──
  add('performance', 'HTTPS', 5, finalUrl.protocol === 'https:' ? 'pass' : 'fail', finalUrl.protocol, 'Serve everything over HTTPS — ranking + trust signal.');
  const secH = home.res.headers;
  add('performance', 'HSTS header', 3, secH.get('strict-transport-security') ? 'pass' : 'warn',
    secH.get('strict-transport-security') || 'missing',
    'Add Strict-Transport-Security — browsers then refuse http entirely; Semrush/Ahrefs flag its absence.');
  add('performance', 'Content-Security-Policy', 3, secH.get('content-security-policy') ? 'pass' : 'warn',
    secH.get('content-security-policy')?.slice(0, 50) || 'missing',
    'Set a Content-Security-Policy — blocks injected scripts; start with default-src \'self\' and widen.');
  add('performance', 'X-Content-Type-Options', 2, /nosniff/i.test(secH.get('x-content-type-options') || '') ? 'pass' : 'warn',
    secH.get('x-content-type-options') || 'missing',
    'Add X-Content-Type-Options: nosniff — one header line, stops MIME sniffing attacks.');
  add('performance', 'HTML size', 4, bytes < 400_000 ? 'pass' : bytes < 1_000_000 ? 'warn' : 'fail', `${(bytes / 1024).toFixed(0)} KB`,
    'Trim HTML/CSS/inline JS — aim <400KB document.');
  add('performance', 'Response time', 4, ms < 1500 ? 'pass' : ms < 3000 ? 'warn' : 'fail', `${ms}ms TTFB`,
    'Aim for <1.5s TTFB — cache, CDN, or faster hosting.');
  const encoding = home.res.headers.get('content-encoding') || '';
  add('performance', 'Compression', 3, /gzip|br|deflate/.test(encoding) ? 'pass' : 'warn', encoding || 'none',
    'Enable gzip/brotli compression on the server/CDN.');
  const mixed = /https:/.test(finalUrl.protocol) && /(?:src|href)=["']http:\/\//i.test(html);
  add('performance', 'No mixed content', 2, mixed ? 'fail' : 'pass', mixed ? 'http:// resources on https page' : 'clean',
    'Serve all resources over HTTPS — browsers block mixed content.');
  const analytics = /googletagmanager|gtag|analytics|plausible|umami|clarity/.test(html);
  add('performance', 'Analytics installed', 2, analytics ? 'pass' : 'warn', analytics ? 'detected' : 'none found',
    'Install analytics + Google Search Console — you can\'t improve what you don\'t measure.');
  const scriptCount = $('script').length;
  const inlineJs = $('script:not([src])').map((_, el) => ($(el).html() || '').length).get().reduce((a, b) => a + b, 0);
  add('performance', 'Script weight', 3, scriptCount <= 15 && inlineJs < 80000 ? 'pass' : scriptCount <= 30 ? 'warn' : 'fail',
    `${scriptCount} scripts · ${(inlineJs / 1024).toFixed(0)}KB inline`,
    'Every script is main-thread time — audit trackers and bundles; cut what isn\'t earning its bytes.');
  const cacheCtl = home.res.headers.get('cache-control') || '';
  add('performance', 'Cache policy', 2, /max-age=[1-9]\d{3,}/.test(cacheCtl) ? 'pass' : /max-age|s-maxage|public/i.test(cacheCtl) ? 'warn' : 'fail',
    cacheCtl || 'none', 'Serve Cache-Control with a real max-age — repeat visits and crawls should hit cache, not origin.');
  const domNodes = $('*').length;
  add('performance', 'DOM size', 2, domNodes < 1500 ? 'pass' : domNodes < 3000 ? 'warn' : 'fail',
    `${domNodes.toLocaleString()} elements`,
    'Trim DOM depth — >1,500 nodes slows rendering + interaction on every device; flatten wrappers, virtualize long lists.');
  const hints = (html.match(/rel=["'](?:preconnect|dns-prefetch|preload)/gi) || []).length;
  add('performance', 'Resource hints', 1, hints ? 'pass' : 'warn', `${hints} preconnect/preload hints`,
    'Add <link rel="preconnect"> for third-party origins (fonts, CDNs, analytics) — free ~100ms each.');
  const imgSrcs = $('img').map((_, el) => $(el).attr('src') || '').get();
  const legacyImgs = imgSrcs.filter(s => /\.(jpe?g|png|gif)(\?\S*)?$/i.test(s)).length;
  add('performance', 'Modern image formats', 2, !imgSrcs.length ? 'warn' : legacyImgs / imgSrcs.length <= 0.4 ? 'pass' : 'warn',
    imgSrcs.length ? `${legacyImgs}/${imgSrcs.length} jpeg/png/gif` : 'no images',
    'Serve WebP/AVIF — typically 30-60% smaller than jpeg/png at equal quality.');
  const psi = await psiPromise;
  const psiPerf = psi?.lighthouseResult?.categories?.performance?.score;
  if (psiPerf != null) {
    const s = Math.round(psiPerf * 100);
    const lab = psi.lighthouseResult?.audits || {};
    const lcp = lab['largest-contentful-paint']?.displayValue || 'n/a';
    add('performance', 'Google PageSpeed (mobile)', 6, s >= 90 ? 'pass' : s >= 50 ? 'warn' : 'fail', `${s}/100 · LCP ${lcp}`,
      'Improve Core Web Vitals — compress images, defer JS, use a CDN.');
  }

  // ── AI / LLM readiness (GEO — will ChatGPT, Perplexity, AI Overviews cite you?) ──
  let llmsTxt = null, robotsBody = '';
  try { const r = await fetch(`${finalUrl.origin}/llms.txt`, { signal: AbortSignal.timeout(8000) }); llmsTxt = r.ok && (await r.text()).length > 40; } catch {}
  try { const r = await fetch(`${finalUrl.origin}/robots.txt`, { signal: AbortSignal.timeout(8000) }); if (r.ok) robotsBody = await r.text(); } catch {}
  const aiBots = ['gptbot', 'oai-searchbot', 'claudebot', 'perplexitybot', 'google-extended', 'ccbot', 'anthropic-ai', 'meta-externalagent'];
  const blocked = aiBots.filter(b => new RegExp(`user-agent:\\s*${b}[\\s\\S]*?disallow:\\s*\/`, 'i').test(robotsBody));
  add('technical', 'Sitemap declared in robots.txt', 2, /sitemap:\s*\S+/i.test(robotsBody) ? 'pass' : 'warn',
    /sitemap:\s*\S+/i.test(robotsBody) ? 'declared' : 'not declared',
    'Add "Sitemap: https://yoursite.com/sitemap.xml" to robots.txt — it\'s the discovery hint every crawler reads first.');
  add('ai-readiness', 'AI crawlers allowed', 5, !robotsBody ? 'warn' : blocked.length > 2 ? 'fail' : blocked.length ? 'warn' : 'pass',
    blocked.length ? `blocking: ${blocked.join(', ')}` : robotsBody ? 'no AI-bot blocks' : 'no robots.txt',
    'Don\'t disallow GPTBot/ClaudeBot/PerplexityBot/OAI-SearchBot in robots.txt unless intentional — blocking them removes you from AI answers.');
  add('ai-readiness', 'llms.txt', 4, llmsTxt ? 'pass' : 'warn', llmsTxt ? 'found' : 'missing',
    'Publish /llms.txt — a markdown map of your key pages for LLM crawlers (emerging standard; trivial to add).');
  const faqSchema = ldTypes.some(t => /faqpage|qapage|howto/i.test(t || ''));
  add('ai-readiness', 'FAQ/HowTo schema', 4, faqSchema ? 'pass' : 'warn', faqSchema ? 'found' : 'none',
    'FAQPage schema is one of the highest-yield AI-citation surfaces — mark up your FAQ section.');
  const hasFaqContent = /faq|frequently asked/i.test(bodyText) || $('h2,h3').filter((_, el) => /\?$/.test($(el).text().trim())).length >= 2;
  add('ai-readiness', 'Q&A-style content', 3, hasFaqContent ? 'pass' : 'warn',
    hasFaqContent ? 'detected' : 'no question-format content', 'AI answers quote question→answer pairs. Add an FAQ block with real buyer questions.');
  const firstPara = $('p').first().text().trim();
  const answerFirst = /^(?:[A-Z][^.!?]*\s){0,12}(?:is|are|provides?|offers?|sells?|helps?)/i.test(firstPara) || firstPara.length > 40;
  add('ai-readiness', 'Answer-first intro', 3, answerFirst ? 'pass' : 'warn',
    firstPara ? `"${firstPara.slice(0, 80)}…"` : 'no intro paragraph found',
    'Open with a definition-style sentence — "X is a Y that does Z" — the format AI extracts best.');
  const sameAs = /"sameAs"\s*:\s*\[/i.test(html) || socials.length >= 2;
  add('ai-readiness', 'Entity identity (sameAs/socials)', 4, sameAs && hasOrg ? 'pass' : sameAs || hasOrg ? 'warn' : 'fail',
    `${hasOrg ? 'org-schema ✓' : 'no org-schema'} · ${socials.length} socials`,
    'Add Organization schema with sameAs → your socials. This is how LLMs resolve "who is this brand".');
  const aboutLink = links.some(h => /about|contact|team|company/i.test(h || ''));
  add('ai-readiness', 'E-E-A-T signals (about/contact pages)', 3, aboutLink ? 'pass' : 'warn',
    aboutLink ? 'found' : 'no about/contact links', 'Link About + Contact pages — trust signals both Google and LLMs look for.');
  const textRatio = Math.round((bodyText.length / Math.max(html.length, 1)) * 100);
  add('ai-readiness', 'Server-rendered content', 4, textRatio >= 10 || words >= 300 ? 'pass' : 'fail',
    `${textRatio}% text-to-HTML ratio, ~${words} words`,
    'AI crawlers and some search bots don\'t execute JS — if content only appears client-side, you\'re invisible. Use SSR/SSG.');
  const brandSlug = (domain || '').replace(/^www\./, '').split('.')[0].toLowerCase();
  const titleSlug = (title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  add('ai-readiness', 'Brand in title + domain match', 3,
    titleSlug && brandSlug && titleSlug.includes(brandSlug) ? 'pass' : 'warn',
    `title "${title.slice(0, 40)}" vs domain ${domain}`,
    'Put your brand name in the homepage title — entity matching for AI answers and brand SERP.');
  const distinctTypes = new Set(ldTypes.filter(Boolean)).size;
  add('ai-readiness', 'Schema depth', 3, distinctTypes >= 3 ? 'pass' : distinctTypes >= 2 ? 'warn' : 'fail',
    `${distinctTypes} distinct types (${[...new Set(ldTypes.filter(Boolean))].slice(0, 4).join(', ') || 'none'})`,
    'Layer schema types — Organization + WebSite + Product/FAQ/Breadcrumb — richer graphs get cited more.');
  const hasDate = $('time[datetime]').length > 0 || /"datePublished"|"dateModified"/.test(html) || (await auxPromise).lastmod > 0;
  add('ai-readiness', 'Content freshness signals', 2, hasDate ? 'pass' : 'warn',
    hasDate ? 'dated content/sitemap found' : 'no dates anywhere',
    'Add datePublished/dateModified — AI engines prefer citing content they can tell is current.');

  // ── programmatic SEO readiness ──
  let sitemapUrls = 0;
  try {
    const r = await fetch(`${finalUrl.origin}/sitemap.xml`, { signal: AbortSignal.timeout(8000) });
    if (r.ok) sitemapUrls = ((await r.text()).match(/<loc>/g) || []).length;
  } catch {}
  add('programmatic', 'Sitemap coverage', 5, sitemapUrls >= 20 ? 'pass' : sitemapUrls >= 5 ? 'warn' : 'fail',
    sitemapUrls ? `${sitemapUrls} URLs` : 'no sitemap',
    'Programmatic SEO needs a real sitemap listing every indexable page — generate and submit it.');
  const blogLink = links.some(h => /blog|articles|resources|news|guides|learn|docs|insights/i.test(h || ''));
  add('programmatic', 'Content hub exists', 4, blogLink ? 'pass' : 'fail', blogLink ? 'found' : 'no blog/resources link',
    'Add a blog/resources hub — pSEO starts with indexable informational pages.');
  const templatePages = internal.filter(h => /\/(category|categories|products|services|locations|compare|vs|reviews?|pricing|best)\b/i.test(h)).length;
  add('programmatic', 'Template page patterns', 4, templatePages >= 3 ? 'pass' : templatePages ? 'warn' : 'fail',
    `${templatePages} category/product/compare links`,
    'Scalable SEO comes from template pages — /category/x, /compare/x-vs-y, /best-z — build at least one repeatable pattern.');
  const deepLinks = internal.filter(h => (h.match(/\//g) || []).length >= 2).length;
  add('programmatic', 'Site architecture depth', 3, deepLinks >= 5 ? 'pass' : 'warn', `${deepLinks} nested URLs`,
    'Organize content in clean URL hierarchies — /category/item beats flat or parameter URLs.');
  add('programmatic', 'Clean URL structure', 3,
    internal.every(h => !/[?&]/.test(h) && h === h.toLowerCase()) ? 'pass' : 'warn',
    internal.some(h => /[?&]/.test(h)) ? 'parameter URLs detected' : 'clean',
    'Keep URLs lowercase, hyphenated, parameter-free — pSEO templates depend on clean patterns.');
  const pageCount = internal.length;
  add('programmatic', 'Indexable page base', 4, pageCount >= 15 ? 'pass' : pageCount >= 5 ? 'warn' : 'fail',
    `${pageCount} internal pages linked`,
    'More indexable pages = more surface for search + AI citations. Build out informational content.');

  // ── deep technical probes (parallel fetches resolved here) ──
  const aux = await auxPromise.catch(() => null);
  if (aux) {
    if (finalUrl.protocol === 'https:')
      add('technical', 'HTTP → HTTPS redirect', 3, aux.httpsRedirect === true ? 'pass' : aux.httpsRedirect === false ? 'fail' : 'warn',
        aux.httpsRedirect == null ? 'http probe failed' : aux.httpsRedirect ? 'redirects to https' : 'http stays http',
        'Redirect all http:// traffic to https:// — duplicate unsecured copies split signals.');
    if (aux.canonical != null)
      add('technical', 'www/apex canonicalization', 2, aux.canonical ? 'pass' : 'fail',
        aux.canonical ? 'both hosts resolve to one' : 'www + apex serve separate copies',
        'Pick one host (www or apex) and redirect the other — two live copies split PageRank.');
    if (aux.notFound != null)
      add('technical', 'Proper 404 status', 2, aux.notFound === 404 || aux.notFound === 410 ? 'pass' : 'fail',
        `nonexistent URL → HTTP ${aux.notFound}`,
        'Missing pages must return 404/410 — a 200 "not found" page (soft-404) wastes crawl budget.');
    if (aux.titles.length >= 2) {
      const unique = new Set(aux.titles.map(t => t.toLowerCase().trim())).size;
      add('technical', 'Unique page titles', 4, unique === aux.titles.length ? 'pass' : 'fail',
        `${unique}/${aux.titles.length} sampled titles unique`,
        'Duplicate titles collapse pages into one entity — give every indexable page its own title.');
    }
    // ── site-wide sampling: the homepage is rarely the problem — interior
    // pages are. These checks carry real weight so a pretty homepage over a
    // broken site can't fake the score.
    const live = aux.pages.filter(p => p.status === 200);
    if (live.length) {
      const n = live.length;
      const missing = k => live.filter(p => !p[k]).length;
      const noTitle = live.filter(p => !p.title).length;
      add('site-wide', 'Titles on interior pages', 5, noTitle === 0 ? 'pass' : 'fail',
        `${noTitle}/${n} sampled pages missing a <title>`,
        'A page with no title ranks on nothing — every indexable page needs a unique <title>.');
      const noDesc = missing('metaDesc');
      add('site-wide', 'Meta descriptions (interior pages)', 5, noDesc === 0 ? 'pass' : 'fail',
        `${noDesc}/${n} sampled pages missing one`,
        'Every indexable page needs its own meta description — Google writes a worse one when you don\'t.');
      const dupDesc = n - new Set(live.map(p => p.metaDescText).filter(Boolean)).size;
      if (dupDesc) add('site-wide', 'Duplicate meta descriptions', 3, 'fail',
        `${dupDesc} sampled pages share one description`,
        'Duplicate meta descriptions merge pages in Google\'s eyes — write a unique one per page.');
      const noH1 = missing('h1');
      add('site-wide', 'H1 on interior pages', 4, noH1 === 0 ? 'pass' : 'fail',
        `${noH1}/${n} sampled pages missing one`,
        'Each page needs exactly one H1 — it\'s the primary relevance signal for that URL.');
      const noCan = missing('canonical');
      add('site-wide', 'Canonical tags (interior pages)', 3, noCan === 0 ? 'pass' : 'warn',
        `${noCan}/${n} sampled pages missing one`,
        'Canonical on every page prevents ?utm, trailing-slash and parameter URLs from splitting rankings.');
      const noidx = live.filter(p => p.noindex).length;
      if (noidx) add('site-wide', 'Accidental noindex (interior pages)', 5, 'fail',
        `${noidx}/${n} sampled pages set noindex`,
        'noindex on real pages removes them from Google entirely — remove the tag unless intentional.');
      const thin = live.filter(p => p.thin).length;
      add('site-wide', 'Thin content (interior pages)', 4, thin === 0 ? 'pass' : thin / n <= 0.3 ? 'warn' : 'fail',
        `${thin}/${n} sampled pages under ~150 words`,
        'Near-empty pages drag the whole site — expand or noindex them; Google judges the average, not the best page.');
      const altPages = live.filter(p => p.altPct != null);
      if (altPages.length) {
        const weakAlt = altPages.filter(p => p.altPct < 70).length;
        add('site-wide', 'Alt text coverage (interior pages)', 3, weakAlt === 0 ? 'pass' : 'warn',
          `${weakAlt}/${altPages.length} sampled pages under 70% alt coverage`,
          'Interior-page images need alt text too — image search + accessibility + entity signals site-wide.');
      }
      const noSchema = live.filter(p => !p.schema).length;
      add('site-wide', 'Structured data (interior pages)', 3, noSchema === 0 ? 'pass' : noSchema / n <= 0.5 ? 'warn' : 'fail',
        `${noSchema}/${n} sampled pages have no JSON-LD`,
        'Article/Product/Breadcrumb schema on interior pages is what AI engines quote — homepage-only schema leaves most of the site invisible.');
      const dead = aux.pages.filter(p => !p.status || p.status >= 400);
      if (dead.length) {
        add('site-wide', 'Sitemap lists dead URLs', 3, 'fail',
          `${dead.length}/${aux.pages.length} sampled sitemap URLs returned ${dead[0]?.status || 'timeout'}`,
          'Remove dead URLs from the sitemap — crawlers treat stale sitemaps as a quality signal.');
        dead.forEach(p => issue('fail', 'Sitemap lists dead URLs', p.url, `HTTP ${p.status || 'timeout'}`, 'remove the URL from the sitemap or restore the page'));
      }
      // per-page issue rows — the page-wise matrix the paid report prints
      for (const p of live) {
        const u = p.url || 'interior page';
        if (!p.title) issue('fail', 'Missing <title>', u, null, 'add a unique, keyword-led <title>');
        if (!p.metaDesc) issue('fail', 'Missing meta description', u, null, 'write a unique 120-160 char description');
        if (!p.h1) issue('fail', 'Missing H1', u, null, 'add exactly one H1 naming the page topic');
        if (p.noindex) issue('fail', 'Page set to noindex', u, 'meta robots noindex', 'remove noindex — the page is invisible to Google');
        if (!p.canonical) issue('warn', 'Missing canonical', u, null, 'add <link rel="canonical">');
        if (p.thin) issue('warn', 'Thin content', u, `~${p.words} words`, 'expand to ≥300 words or fold into a stronger page');
        if (p.altPct != null && p.altPct < 70) issue('warn', 'Weak image alt coverage', u, `${p.altPct}% alts`, 'add descriptive alt text to the page\'s images');
        if (!p.schema) issue('warn', 'No structured data', u, null, 'add page-type JSON-LD (Article/Product/Breadcrumb/FAQ)');
      }
    }
    if (aux.brokenImgs != null) {
      add('content', 'Broken images (sampled)', 3, aux.brokenImgs === 0 ? 'pass' : 'fail',
        `${aux.brokenImgs}/${aux.imgsSampled} sampled image URLs failed`,
        'Fix or remove dead image URLs — broken media reads as abandoned to users and crawlers.');
      (aux.brokenImgSrcs || []).forEach(src => issue('fail', 'Broken images (sampled)', finalUrl.href, `img ${String(src).split('?')[0].slice(-60)}`, 'restore or remove the dead image URL'));
    }
    if (aux.brokenOut != null) {
      add('links', 'Broken outbound links (sampled)', 3, aux.brokenOut === 0 ? 'pass' : 'warn',
        `${aux.brokenOut}/${aux.outSampled} external links dead`,
        'Update or remove dead outbound links — they leak trust and annoy users.');
      (aux.brokenOutUrls || []).forEach(u => issue('warn', 'Broken outbound links (sampled)', finalUrl.href, `link → ${u}`, 'update or remove the dead link'));
    }
  }

  // ── score ──
  const total = checks.reduce((s, c) => s + c.points, 0);
  const got = checks.reduce((s, c) => s + c.got, 0);
  const score = Math.round(got / total * 100);
  const grade = score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 50 ? 'C' : score >= 30 ? 'D' : 'F';
  const groups = {};
  for (const c of checks) {
    groups[c.group] = groups[c.group] || { got: 0, max: 0, pass: 0, warn: 0, fail: 0 };
    groups[c.group].got += c.got; groups[c.group].max += c.points;
    groups[c.group][c.status]++;
  }
  const topIssues = checks.filter(c => c.status === 'fail').sort((a, b) => b.points - a.points).slice(0, 6)
    .map(c => ({ label: c.label, group: c.group, points: c.points, fix: c.fix }));
  // fix plan (auditfix SKU): every non-pass check, ordered by impact
  const fixPlan = checks.filter(c => c.status !== 'pass')
    .sort((a, b) => b.points - a.points)
    .map((c, i) => ({ step: i + 1, group: c.group, label: c.label, status: c.status, impact: `${c.points}pts`, fix: c.fix }));
  return {
    url: finalUrl.href, domain, score, grade, fetchMs: ms,
    summary: { pass: checks.filter(c => c.status === 'pass').length, warn: checks.filter(c => c.status === 'warn').length, fail: checks.filter(c => c.status === 'fail').length },
    groups, checks, topIssues, fixPlan,
    // element-level evidence + sampled-page matrix — the paid deep report
    // renders these row by row (which image, which link, which page)
    issues, pages: (await auxPromise.catch(() => null))?.pages || [],
    auditedAt: new Date().toISOString(),
  };
}
