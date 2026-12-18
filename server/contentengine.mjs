// server/contentengine.mjs — the content autopilot: keyword research → answer-first
// articles (AEO formatted, FAQ schema) → WordPress publish → IndexNow ping.
import crypto from 'node:crypto';
import { q, one } from './db.mjs';
import { askText } from '../src/llm.mjs';

const OAKEY = () => process.env.OPENAI_API_KEY;

// ---------- keyword research ----------
export async function researchKeywords(site) {
  const kit = typeof site.kit === 'string' ? JSON.parse(site.kit) : (site.kit || {});
  const desc = (kit.descriptions?.medium || kit.tagline || '').slice(0, 400);
  const res = await askText(`You are an SEO strategist. For the business below, find 30 article keywords it can realistically rank for — long-tail, question-style where natural, low-to-medium competition. Mix informational and commercial intent. No generic one-word keywords.

Business: ${kit.name || site.domain} (${site.domain})
Niche: ${site.niche || 'general'}
What they do: ${desc}

Return JSON only: {"keywords":[{"keyword":"...","intent":"informational|commercial","difficulty":"low|medium","question":true|false}]}`, { maxTokens: 1800, system: 'Return only valid JSON.' });
  const text = typeof res === 'string' ? res : res?.text || '';
  let parsed;
  try { parsed = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch { parsed = { keywords: [] }; }
  return (parsed.keywords || []).slice(0, 30);
}

export async function planKeywords(siteId) {
  const site = await one('SELECT * FROM content_sites WHERE id=$1', [siteId]);
  const kws = await researchKeywords(site);
  let added = 0;
  for (const k of kws) {
    const r = await q(
      `INSERT INTO content_articles(site_id, keyword, meta, status) VALUES ($1,$2,$3,'planned') ON CONFLICT (site_id, keyword) DO NOTHING RETURNING id`,
      [siteId, k.keyword, JSON.stringify({ intent: k.intent, difficulty: k.difficulty })]);
    if (r.length) added++;
  }
  await schedulePlanned(siteId);
  return { researched: kws.length, added };
}

// assign publish dates to planned articles following the cadence (weekdays 0-6)
export async function schedulePlanned(siteId) {
  const site = await one('SELECT cadence FROM content_sites WHERE id=$1', [siteId]);
  const cadence = (typeof site.cadence === 'string' ? JSON.parse(site.cadence) : site.cadence) || [1, 2, 3, 4, 5];
  const rows = await q('SELECT id FROM content_articles WHERE site_id=$1 AND status=$2 AND scheduled_for IS NULL ORDER BY created_at', [siteId, 'planned']);
  let day = new Date();
  day.setDate(day.getDate() + 1);
  for (const r of rows) {
    while (!cadence.includes(day.getDay())) day.setDate(day.getDate() + 1);
    await q('UPDATE content_articles SET scheduled_for=$1 WHERE id=$2', [day.toISOString().slice(0, 10), r.id]);
    day.setDate(day.getDate() + 1);
  }
  return rows.length;
}

// ---------- research pass: live web search as the SERP grounding ----------
async function researchPass(keyword, business) {
  if (!OAKEY()) return null;
  try {
    const r = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${OAKEY()}` },
      body: JSON.stringify({
        model: 'gpt-4.1',
        tools: [{ type: 'web_search' }],
        input: `Research the current top-ranking content for the search query "${keyword}". List: 1) what the top pages cover (sections, angles), 2) the search intent, 3) 4-6 questions people ask about this, 4) key facts with sources worth citing. Be concise — this is briefing a writer for ${business}.`,
      }),
      signal: AbortSignal.timeout(60000),
    });
    const j = await r.json();
    const contents = (j.output || []).filter(o => o.type === 'message').flatMap(o => o.content || []);
    const text = contents.filter(c => c.type === 'output_text').map(c => c.text).join('\n');
    const citations = [...new Set(contents.flatMap(c => c.annotations || []).filter(a => a.type === 'url_citation').map(a => a.url))];
    return { brief: text, citations };
  } catch { return null; }
}

// ---------- article writing: answer-first AEO format ----------
export async function writeArticle(site, article) {
  const kit = typeof site.kit === 'string' ? JSON.parse(site.kit) : (site.kit || {});
  const biz = kit.name || site.domain;
  const research = await researchPass(article.keyword, biz);
  const meta = typeof article.meta === 'string' ? JSON.parse(article.meta) : (article.meta || {});

  const res = await askText(`Write a complete SEO article in HTML for the keyword "${article.keyword}".

BUSINESS: ${biz} (${site.domain}) — ${kit.descriptions?.short || site.niche || ''}
INTENT: ${meta.intent || 'informational'}
${research ? `RESEARCH BRIEF (use it — match what ranks, cite real sources):\n${research.brief.slice(0, 2500)}\n\nSOURCES you may cite: ${research.citations.slice(0, 6).join(', ')}` : ''}

STRICT FORMAT — this is for AI answer engines AND Google:
1. Start with a direct 2-3 sentence answer to the question the keyword implies (this exact passage gets lifted by AI engines — make it self-contained and declarative).
2. Then an <h2>-structured body, 1400-2200 words total: practical, specific, non-generic. Include real examples, numbers, steps.
3. One section must naturally reference ${biz} where genuinely relevant — no hard selling.
4. End with an FAQ section: 4-6 questions as <h3>, each answered in 2-4 declarative sentences.
5. Output HTML body only (no <html>/<head>): <p>, <h2>, <h3>, <ul>/<ol>, <strong>, <a href> for citations.
6. Also return metadata.

Return JSON only:
{"title":"60-char max title tag","metaDescription":"155-char max","slug":"url-slug","answerFirst":"the exact opening answer text","headings":["h2 list"],"faq":[{"q":"...","a":"..."}],"html":"<p>the full article html…</p>"}`, { maxTokens: 4200, system: 'You are an expert SEO writer producing non-commodity, answer-first content. The current year is ' + new Date().getFullYear() + ' — use current-year references where helpful, never outdated years. Return only valid JSON.' });

  const text = typeof res === 'string' ? res : res?.text || '';
  let out;
  try { out = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); }
  catch { throw new Error('article JSON parse failed'); }

  // FAQPage + Article schema
  const faqSchema = out.faq?.length ? {
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: out.faq.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  } : null;
  const articleSchema = {
    '@context': 'https://schema.org', '@type': 'Article',
    headline: out.title, description: out.metaDescription,
    author: { '@type': 'Organization', name: biz, url: `https://${site.domain}` },
    publisher: { '@type': 'Organization', name: biz, url: `https://${site.domain}` },
    datePublished: new Date().toISOString().slice(0, 10),
    mainEntityOfPage: `https://${site.domain}/${out.slug}/`,
  };
  out.schemaJson = faqSchema ? [articleSchema, faqSchema] : [articleSchema];
  out.researchCitations = research?.citations || [];
  return out;
}

// ---------- WordPress publishing ----------
export async function publishWordPress(site, article, written) {
  if (!site.wp_url || !site.wp_user || !site.wp_app_password) throw new Error('wordpress not connected');
  const base = site.wp_url.replace(/\/+$/, '');
  const schemaHtml = (written.schemaJson || []).map(s => `<script type="application/ld+json">${JSON.stringify(s)}</script>`).join('\n');
  const body = new URLSearchParams({
    title: written.title,
    content: written.html + '\n' + schemaHtml,
    slug: written.slug,
    status: site.review_mode === 'draft' ? 'draft' : 'publish',
    excerpt: written.metaDescription || '',
  });
  const r = await fetch(`${base}/wp-json/wp/v2/posts`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + Buffer.from(`${site.wp_user}:${site.wp_app_password}`).toString('base64'),
    },
    body, signal: AbortSignal.timeout(30000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`WP ${r.status}: ${j.message || 'publish failed'}`);
  return { postId: j.id, link: j.link, status: j.status };
}

// webhook fallback for non-WordPress sites
export async function publishWebhook(site, article, written) {
  if (!site.webhook_url) throw new Error('no publish target connected');
  const r = await fetch(site.webhook_url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: written.title, html: written.html, slug: written.slug, metaDescription: written.metaDescription, schema: written.schemaJson, reviewMode: site.review_mode || 'publish' }),
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`webhook ${r.status}`);
  // webhooks have no draft concept on our side — the receiving system decides;
  // track as published so the customer sees it flowing, not parked as a draft
  return { postId: null, link: null, status: 'publish' };
}

// ---------- IndexNow: instant Bing/Copilot indexing ----------
export async function pingIndexNow(host, urls, key) {
  if (!key) return { skipped: 'no IndexNow key configured' };
  const r = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ host, key, keyLocation: `https://${host}/${key}.txt`, urlList: urls.slice(0, 10000) }),
    signal: AbortSignal.timeout(15000),
  });
  return { status: r.status, ok: r.status === 200 || r.status === 202 };
}

export const newIndexNowKey = () => crypto.randomBytes(16).toString('hex');

// ---------- the daily worker pass ----------
export async function runDueArticles() {
  const due = await q(
    `SELECT a.*, s.domain, s.niche, s.kit, s.wp_url, s.wp_user, s.wp_app_password, s.webhook_url, s.review_mode, s.id AS sid
     FROM content_articles a JOIN content_sites s ON s.id = a.site_id
     WHERE a.status='planned' AND a.scheduled_for <= CURRENT_DATE AND s.status='active' AND s.autopilot
     ORDER BY a.scheduled_for LIMIT 3`);
  const results = [];
  for (const row of due) {
    const site = { id: row.sid, domain: row.domain, niche: row.niche, kit: row.kit, wp_url: row.wp_url, wp_user: row.wp_user, wp_app_password: row.wp_app_password, webhook_url: row.webhook_url, review_mode: row.review_mode };
    try {
      await q(`UPDATE content_articles SET status='writing' WHERE id=$1`, [row.id]);
      const written = await writeArticle(site, row);
      const pub = site.wp_url ? await publishWordPress(site, row, written) : await publishWebhook(site, row, written);
      const isLive = pub.status === 'publish';
      await q(`UPDATE content_articles SET status=$1, title=$2, slug=$3, body_html=$4, meta=$5, schema_json=$6, wp_post_id=$7, published_at=now(), error=NULL WHERE id=$8`,
        [isLive ? 'published' : 'draft', written.title, written.slug, written.html, JSON.stringify({ metaDescription: written.metaDescription, answerFirst: written.answerFirst, citations: written.researchCitations }), JSON.stringify(written.schemaJson), pub.postId, row.id]);
      if (isLive && pub.link) {
        const inowKey = process.env.INDEXNOW_KEY;
        if (inowKey) await pingIndexNow(site.domain, [pub.link], inowKey).catch(() => {});
      }
      results.push({ keyword: row.keyword, ok: true, status: isLive ? 'published' : 'draft', link: pub.link });
    } catch (e) {
      await q(`UPDATE content_articles SET status='failed', error=$1 WHERE id=$2`, [e.message.slice(0, 300), row.id]);
      results.push({ keyword: row.keyword, ok: false, error: e.message });
    }
  }
  return results;
}

// ---------- customer site AI files: llms.txt + entity schema ----------
// generated from the live article inventory — customers paste these on their
// root domain so AI assistants read the site the way the owner intends.
export async function siteFiles(siteId) {
  const site = await one('SELECT * FROM content_sites WHERE id=$1', [siteId]);
  if (!site) throw new Error('site not found');
  const kit = typeof site.kit === 'string' ? JSON.parse(site.kit) : (site.kit || {});
  const articles = await q(
    `SELECT title, post_url, keyword FROM content_articles
      WHERE site_id=$1 AND status='published' AND post_url IS NOT NULL
      ORDER BY published_at DESC LIMIT 100`, [siteId]);
  const name = kit.name || site.domain;
  const desc = kit.descriptions?.medium || kit.tagline || site.niche || '';

  const lines = [
    `# ${name}`, '',
    `> ${desc.replace(/\n+/g, ' ').slice(0, 300)}`, '',
    `## About`, '',
    `- [${name}](https://${site.domain}/): ${desc.slice(0, 120)}`,
  ];
  if (articles.length) {
    lines.push('', '## Articles', '');
    for (const a of articles) lines.push(`- [${a.title || a.keyword}](${a.post_url})`);
  }
  const llmsTxt = lines.join('\n') + '\n';

  const schema = {
    '@context': 'https://schema.org', '@type': 'Organization',
    name, url: `https://${site.domain}/`, description: desc.slice(0, 300),
    ...(kit.assets?.logo ? { logo: kit.assets.logo } : {}),
    ...(kit.founded ? { foundingDate: String(kit.founded) } : {}),
    ...(kit.contact?.email ? { email: kit.contact.email } : {}),
    ...(kit.contact?.phone ? { telephone: kit.contact.phone } : {}),
    sameAs: Object.values(kit.socials || {}).filter(v => typeof v === 'string' && v.startsWith('http')),
  };
  const orgSchemaTag = `<script type="application/ld+json">\n${JSON.stringify(schema, null, 2)}\n</script>`;

  return { llmsTxt, orgSchemaTag, articleCount: articles.length,
    instructions: 'Place llms.txt at your domain root (https://' + site.domain + '/llms.txt) and paste the schema tag into your homepage <head>. Our published articles already carry Article+FAQ schema inline.' };
}
