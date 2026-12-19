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

  // PageSpeed Insights runs in parallel with our own checks (free API, key optional)
  const psiPromise = fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(finalUrl.href)}&strategy=mobile&category=performance&category=seo${process.env.PSI_API_KEY ? `&key=${process.env.PSI_API_KEY}` : ''}`, { signal: AbortSignal.timeout(30000) })
    .then(r => r.ok ? r.json() : null).catch(() => null);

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
  const ldTypes = $('script[type="application/ld+json"]').map((_, el) => {
    try { const j = JSON.parse($(el).text()); return [j['@type']].flat().concat(j['@graph']?.map(g => g['@type']) || []); } catch { return []; }
  }).get().flat();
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
  add('technical', 'Twitter card', 1, $('meta[name="twitter:card"]').length ? 'pass' : 'warn',
    $('meta[name="twitter:card"]').attr('content') || 'missing', 'Add twitter:card meta for X/Twitter link previews.');
  add('technical', 'Favicon', 2, $('link[rel*="icon"]').length ? 'pass' : 'warn', $('link[rel*="icon"]').length ? 'present' : 'missing', 'Add a favicon — shows in tabs and SERP on some surfaces.');
  add('technical', 'HTML lang attribute', 2, $('html').attr('lang') ? 'pass' : 'warn', $('html').attr('lang') || 'missing', 'Set <html lang="en"> for accessibility + locale signals.');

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
  const imgs = $('img'), imgsNoAlt = imgs.filter((_, el) => !$(el).attr('alt')).length;
  const altPct = imgs.length ? Math.round((imgs.length - imgsNoAlt) / imgs.length * 100) : 100;
  add('content', 'Image alt coverage', 4, altPct >= 90 ? 'pass' : altPct >= 60 ? 'warn' : 'fail', `${altPct}% of ${imgs.length} images`,
    'Write descriptive alt text — image search + accessibility + entity context.');
  const textLen = words;
  add('content', 'Intro paragraph above the fold', 3, textLen >= 60 ? 'pass' : 'warn', `~${textLen} words total`, 'Lead with 1–2 sentences saying what you do, for whom, where — humans and AI both extract this.');

  // ── links ──
  const links = $('a[href]').map((_, el) => $(el).attr('href')).get();
  const internal = [...new Set(links.filter(h => h && !h.startsWith('mailto') && !h.startsWith('tel') && (h.startsWith('/') || h.includes(domain))))];
  const external = [...new Set(links.filter(h => /^https?:\/\//.test(h) && !h.includes(domain)))];
  add('links', 'Internal links', 4, internal.length >= 10 ? 'pass' : internal.length >= 5 ? 'warn' : 'fail', `${internal.length} internal links`,
    'Link to your key pages from the homepage — distributes authority and aids crawling.');
  add('links', 'Outbound links', 2, external.length ? 'pass' : 'warn', `${external.length} external`,
    'Linking to authoritative sources is a positive relevance signal.');
  const socials = external.filter(h => /facebook|twitter|x\.com|linkedin|instagram|youtube|tiktok/.test(h));
  add('links', 'Social profiles linked', 3, socials.length ? 'pass' : 'warn', `${socials.length} social links`,
    'Link your social profiles — brand SERP + entity verification (and matches schema sameAs).');
  // broken-link sample
  let broken = 0;
  const sample = internal.filter(h => h.startsWith('/')).slice(0, 8);
  await Promise.all(sample.map(async p => {
    try { const r = await fetch(new URL(p, finalUrl.origin).href, { method: 'HEAD', headers: UA, signal: AbortSignal.timeout(8000), redirect: 'follow' }); if (r.status >= 400) broken++; }
    catch { broken++; }
  }));
  add('links', 'Broken internal links (sampled)', 4, broken === 0 ? 'pass' : 'fail', `${broken}/${sample.length} broken`,
    'Fix or redirect broken internal links — crawl waste + bad UX.');
  const bodyText = $('body').text() || '';
  const hasEmail = /[\w.+-]+@[\w-]+\.[\w.]{2,}/.test(bodyText + html.slice(0, 20000));
  const hasPhone = /\+?\d[\d\s().-]{7,}\d/.test(bodyText);
  add('links', 'Contact / NAP info', 2, hasEmail && hasPhone ? 'pass' : hasEmail || hasPhone ? 'warn' : 'fail',
    `${hasEmail ? 'email ✓' : 'no email'} · ${hasPhone ? 'phone ✓' : 'no phone'}`,
    'Show a consistent name/address/phone — citations and local SEO depend on matching NAP everywhere.');

  // ── performance ──
  add('performance', 'HTTPS', 5, finalUrl.protocol === 'https:' ? 'pass' : 'fail', finalUrl.protocol, 'Serve everything over HTTPS — ranking + trust signal.');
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
    auditedAt: new Date().toISOString(),
  };
}
