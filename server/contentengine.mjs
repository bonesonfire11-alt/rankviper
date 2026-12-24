// server/contentengine.mjs — the content autopilot: keyword research → answer-first
// articles (AEO formatted, FAQ schema) → WordPress publish → IndexNow ping.
import crypto from 'node:crypto';
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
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

// keyword research via the devin lane — a fix_job asks the agent to research
// and write keywords.json; the done callback feeds applyKeywords. Zero LLM
// credits — the agent does its own live research.
export async function queueKeywordsJob(site) {
  const { ensureFixSchema } = await import('./sitefixer.mjs');
  await ensureFixSchema();
  const ref = `kw-${site.id}`;
  const existing = await one(`SELECT id FROM fix_jobs WHERE kind='keywords' AND ref_id=$1 AND status IN ('queued','claimed')`, [ref]);
  if (existing) return { queued: true, job: existing.id };
  const kit = typeof site.kit === 'string' ? JSON.parse(site.kit) : (site.kit || {});
  const prompt = `You are an SEO strategist doing keyword research for a real business.

BUSINESS: ${kit.name || site.domain} (${site.domain})
NICHE: ${site.niche || kit.categories?.[0] || 'general'}
WHAT THEY DO: ${(kit.descriptions?.medium || kit.tagline || '').slice(0, 400)}
${site.ops_brief ? `OPERATOR BRIEF (highest priority): ${site.ops_brief}` : ''}

TASK: find 30 article keywords this business can realistically rank for. Use your own web research — check what their site covers, what competitors rank on, and pick long-tail, question-style keywords with low-to-medium competition. Mix informational and commercial intent. No generic one-word keywords. Every keyword must be something their site could plausibly publish.

When finished, write keywords.json in this directory:
{"keywords":[{"keyword":"...","intent":"informational|commercial","difficulty":"low|medium","question":true|false}, …30 items]}`;
  const r = await one(
    `INSERT INTO fix_jobs (order_id, step, label, prompt, kind, ref_id) VALUES (NULL,NULL,$1,$2,'keywords',$3) RETURNING id`,
    [`keyword research — ${site.domain}`, prompt, ref]);
  return { queued: true, job: r?.id };
}

export async function applyKeywords(siteId, kws) {
  let added = 0;
  for (const k of (kws || []).slice(0, 30)) {
    if (!k?.keyword) continue;
    const r = await q(
      `INSERT INTO content_articles(site_id, keyword, meta, status) VALUES ($1,$2,$3,'planned') ON CONFLICT (site_id, keyword) DO NOTHING RETURNING id`,
      [siteId, String(k.keyword).slice(0, 300), JSON.stringify({ intent: k.intent, difficulty: k.difficulty })]);
    if (r.length) added++;
  }
  await schedulePlanned(siteId);
  return added;
}

export async function planKeywords(siteId) {
  const site = await one('SELECT * FROM content_sites WHERE id=$1', [siteId]);
  // devin lane: the fixrunner researches keywords — no LLM spend
  if (process.env.KEYWORDS_VIA_DEVIN !== '0' && (process.env.ARTICLES_VIA_DEVIN === '1' || process.env.KEYWORDS_VIA_DEVIN === '1')) {
    return queueKeywordsJob(site);
  }
  const kws = await researchKeywords(site);
  const added = await applyKeywords(siteId, kws);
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
  // internal linking: feed this site's already-published articles so the
  // writer can weave real same-site links — topical authority, not orphan posts
  const siblings = site.id
    ? await q(`SELECT title, link FROM content_articles WHERE site_id=$1 AND status='published' AND link IS NOT NULL AND id<>$2 ORDER BY published_at DESC LIMIT 6`, [site.id, article.id]).catch(() => [])
    : [];

  const res = await askText(`Write a complete SEO article in HTML for the keyword "${article.keyword}".

BUSINESS: ${biz} (${site.domain}) — ${kit.descriptions?.short || site.niche || ''}
INTENT: ${meta.intent || 'informational'}
${site.ops_brief ? `EDITOR'S BRIEF (the client/ops team asked for this — follow it closely): ${String(site.ops_brief).slice(0, 800)}` : ''}
${research ? `RESEARCH BRIEF (use it — match what ranks, cite real sources):\n${research.brief.slice(0, 2500)}\n\nSOURCES you may cite: ${research.citations.slice(0, 6).join(', ')}` : ''}

STRICT FORMAT — this is for AI answer engines AND Google:
1. Start with a direct 2-3 sentence answer to the question the keyword implies (this exact passage gets lifted by AI engines — make it self-contained and declarative).
2. Then an <h2>-structured body, 1500-1800 words: practical, specific, non-generic. Real examples, numbers, steps — zero filler.
3. One section must naturally reference ${biz} where genuinely relevant — no hard selling.
4. End with an FAQ section: 4-6 questions as <h3>, each answered in 2-4 declarative sentences.
5. Output HTML body only (no <html>/<head>): <p>, <h2>, <h3>, <ul>/<ol>, <strong>, <a href> for citations.
6. Also return metadata.${siblings.length ? `\n8. INTERNAL LINKS — where genuinely relevant, link to these existing articles on the same site (use the exact URLs, natural anchor text, 1-3 links): ${siblings.map(s => `${s.title} — ${s.link}`).join(' | ')}` : ''}
7. Human voice, plagiarism-free: original phrasing and examples only, varied sentence lengths, contractions where natural, address "you". Banned AI tells: "delve", "furthermore", "it's important to note", "in today's fast-paced world", "navigate the landscape". Current year is ${new Date().getFullYear()}.

Return JSON only:
{"title":"60-char max title tag","metaDescription":"155-char max","slug":"url-slug","answerFirst":"the exact opening answer text","headings":["h2 list"],"faq":[{"q":"...","a":"..."}],"html":"<p>the full article html…</p>"}`, { maxTokens: 4200, system: 'You are an expert SEO writer producing non-commodity, answer-first content. The current year is ' + new Date().getFullYear() + ' — use current-year references where helpful, never outdated years. Return only valid JSON.' });

  const text = typeof res === 'string' ? res : res?.text || '';
  let out;
  try { out = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); }
  catch { throw new Error('article JSON parse failed'); }
  out.researchCitations = research?.citations || [];
  return withSchema(out, biz, site.domain);
}

// attach Article + FAQPage schema — shared by inline-LLM and agent-written paths
function withSchema(out, biz, domain) {
  const faqSchema = out.faq?.length ? {
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: out.faq.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
  } : null;
  const articleSchema = {
    '@context': 'https://schema.org', '@type': 'Article',
    headline: out.title, description: out.metaDescription,
    author: { '@type': 'Organization', name: biz, url: `https://${domain}` },
    publisher: { '@type': 'Organization', name: biz, url: `https://${domain}` },
    datePublished: new Date().toISOString().slice(0, 10),
    mainEntityOfPage: `https://${domain}/${out.slug}/`,
  };
  out.schemaJson = faqSchema ? [articleSchema, faqSchema] : [articleSchema];
  return out;
}

// ---------- agent-written articles (ARTICLES_VIA_DEVIN=1) ----------
// The runner (tools/fixrunner.mjs) claims these jobs and `devin -p` writes the
// article — uses the operator's Devin subscription instead of per-call LLM
// credits. Devin saves article.json in its work dir; the runner posts it back.
function articleJobPrompt(site, article, biz, meta) {
  // admin-login sites: the agent gets backend credentials and figures out
  // the CMS — wp-login admin creds also unlock REST API basic auth on most
  // hosts; others accept login-form or have documented APIs
  if (site.platform === 'other' && site.creds?.adminUrl) {
    return `You are a professional SEO content writer with backend admin access to the customer's website.

SITE: ${site.domain} — ${biz} (${site.niche || ''})
ADMIN LOGIN: ${site.creds.adminUrl} — user: ${site.creds.username} — password: ${site.creds.password}
${site.creds.notes ? `Customer notes: ${site.creds.notes}` : ''}

TASK: Write a complete article for the keyword "${article.keyword}", then publish it on the site.

DELIVERY (both required):
A) Log into the admin backend and publish the article as a live post/page. Try in order: (1) CMS REST API with these credentials (many admin logins work for REST basic-auth — e.g. /wp-json/wp/v2/posts on WordPress), (2) the platform's documented API, (3) form-based login + POST via curl cookies. Confirm the article is live and record its public URL.
B) Write article.json in the working directory containing exactly:
{"title":"≤60 chars","metaDescription":"140–155 chars","slug":"url-slug","answerFirst":"2–3 sentence opening answer","faq":[{"q":"...","a":"..."}],"html":"<p>…</p>"}

QUALITY: 1500–1800 words, answer-first opening, 5–8 descriptive H2s, FAQ at the end, current-year facts, original phrasing, no AI tells, one natural mention of ${biz}.
Reply with one line: word count + live URL (or exactly why publishing failed).`;
  }
  // ghost sites: the agent posts through the Ghost Admin API directly
  if (site.platform === 'ghost' && site.creds?.adminKey) {
    return `You are a professional SEO content writer with Ghost Admin API access.

SITE: ${site.creds.siteUrl} — ${biz} (${site.niche || ''})
GHOST ADMIN API KEY (id:secret): ${site.creds.adminKey}

TASK: Write a complete article for the keyword "${article.keyword}", then publish it.

DELIVERY (both required):
A) POST it to Ghost Admin API at ${site.creds.siteUrl}/ghost/api/admin/posts/ — mint a short-lived HS256 JWT from the admin key (id = key id, secret = hex-decoded), send {"posts":[{"title":..., "html":..., "status":"published", "meta_title":..., "meta_description":...}]}. Verify it appears at ${site.creds.siteUrl}.
B) Write article.json in the working directory containing exactly:
{"title":"≤60 chars","metaDescription":"140–155 chars","slug":"url-slug","answerFirst":"2–3 sentence opening answer","faq":[{"q":"...","a":"..."}],"html":"<p>…</p>"}

QUALITY: 1500–1800 words, answer-first opening, 5–8 descriptive H2s, FAQ at the end, current-year facts, original phrasing, no AI tells, one natural mention of ${biz}.
Reply with one line: word count + post URL.`;
  }
  // ftp-connected sites: the agent uploads the finished HTML itself via lftp
  if (site.platform === 'ftp' && site.creds?.host) {
    const f = site.creds;
    const blogDir = `${(f.webroot || '').replace(/\/+$/, '') || ''}/blog`;
    return `You are a professional SEO content writer with direct file access to the customer's website.

SITE: ${site.domain} — ${biz} (${site.niche || ''})
FTP ACCESS: host=${f.host} port=${f.port || '21'} user=${f.user} password=${f.password} webroot=${f.webroot || '/'}

TASK: Write a complete, publication-ready article for the keyword "${article.keyword}", then publish it to the site.

DELIVERY (both required):
A) Create the article as a complete HTML page at local path article-page.html — a standalone <html> page styled plainly (title, meta description tag, semantic article body: 1500–1800 words, answer-first opening, 5–8 descriptive H2s, FAQ at the end, no AI tells like "delve" or "furthermore"). Then upload it via lftp:
   mkdir -p equivalent: lftp -u "${f.user},${f.password}" -e "mkdir -f ${blogDir}; put article-page.html -o ${blogDir}/<slug>/index.html; bye" ${f.host}
   (if the server is SFTP/port 22 use lftp's sftp:// scheme: sftp://${f.host})
B) Write article.json in the working directory containing exactly:
{"title":"≤60 chars","metaDescription":"140–155 chars","slug":"url-slug","answerFirst":"2–3 sentence opening answer","faq":[{"q":"...","a":"..."}],"html":"<p>…</p>"}
(html = body only: <p>,<h2>,<h3>,<ul>/<ol>,<strong>,<a> — same article body as the uploaded page.)

QUALITY: current-year facts, original phrasing, every claim specific, one natural mention of ${biz}.
Reply with one line: word count + uploaded path.`;
  }
  // repo-connected sites: the runner pre-clones — the agent writes the article
  // INTO the repo as a publishable file, commits + pushes, and still writes
  // article.json at the scratch root so we can record it
  if (site.platform === 'github' && site.creds?.repo) {
    const { repo, token, branch, path } = site.creds;
    const blogDir = `${(path || '').replace(/\/+$/, '') ? path.replace(/\/+$/, '') + '/' : ''}content/blog`;
    return `You are a professional SEO content writer working inside a cloned git repository.

REPO: ${repo} (cloned in your working directory)
GIT: clone=https://x-access-token:${token}@github.com/${repo}.git branch=${branch || 'main'}
TASK: Write a complete, publication-ready article for the keyword "${article.keyword}" for ${biz} (${site.domain}) — ${site.niche || ''}.

DELIVERY (both required):
A) Create the article as a markdown file at ${blogDir}/<slug>.md inside the repo — YAML frontmatter (title, description, date: ${new Date().toISOString().slice(0, 10)}, slug), then the article body in markdown (1500–1800 words, answer-first opening, 5–8 descriptive H2 sections, FAQ at the end, no AI tells like "delve" or "furthermore").
B) Write article.json at the REPOSITORY ROOT (outside any git-tracked concern is fine — it can be committed or left uncommitted) containing exactly:
{"title":"≤60 chars","metaDescription":"140–155 chars","slug":"url-slug","answerFirst":"2–3 sentence opening answer","faq":[{"q":"...","a":"..."}],"html":"<p>…</p>"}
(html = the same article body as HTML: <p>,<h2>,<h3>,<ul>/<ol>,<strong> only.)

QUALITY: current-year facts, original phrasing, every claim specific, one natural mention of ${biz}, meta + schema-worthy FAQ.
When done: git add -A && git commit -m "content: ${article.keyword}" && git push origin ${branch || 'main'}.
Reply with one line: word count + file path written.`;
  }
  return `You are a professional SEO content writer producing an article indistinguishable from expert human writing.

TASK: Write a complete, publication-ready article for the keyword "${article.keyword}", then quality-check and revise it, then save the FINAL version as article.json in this directory.

BUSINESS: ${biz} (${site.domain}) — ${site.niche || ''}
INTENT: ${meta.intent || 'informational'}
YEAR: ${new Date().getFullYear()} — every fact, stat and example must be current. No outdated years.

PROCESS (do all three steps — do not skip):
1. DRAFT — write the full article to draft.md.
2. SELF-REVIEW — re-read draft.md against the checklist below and honestly score each item. Note what's weak.
3. REVISE — fix every weak point, then write the final result to article.json.

QUALITY CHECKLIST (all must pass before saving):
- 1500–1800 words in the html body (count them — under 1500 is a fail, expand the weakest section)
- Opens with a direct 2–3 sentence answer to the keyword's question — declarative, self-contained, no "In this article we will"
- 5–8 <h2> sections with descriptive (not cute) headings; logical flow a reader could skim
- Every claim is specific: real steps, numbers, comparisons, examples — zero filler like "in today's fast-paced world"
- Written ENTIRELY by you — plagiarism-free by construction: original phrasing, original structure, original examples. Never copy sentences from sources; synthesize.
- Human voice: vary sentence length, use contractions where natural, occasional short punchy lines, address "you" — no AI tells ("delve", "furthermore", "it's important to note", "navigate the landscape")
- One section references ${biz} naturally where genuinely relevant — no hard selling, no superlatives
- FAQ at the end: 4–6 real questions searchers ask, answered in 2–4 declarative sentences each
- SEO: keyword (or close variant) in title, opening, one H2, and meta description — naturally, not stuffed
- html = body only: <p>, <h2>, <h3>, <ul>/<ol>, <strong>, <a href> for real citations. No <html>/<head>/<img>.

article.json must contain exactly:
{"title":"≤60 chars, keyword-forward, click-worthy but honest","metaDescription":"140–155 chars, benefit + soft CTA","slug":"url-slug","answerFirst":"the exact 2–3 sentence opening answer","faq":[{"q":"...","a":"..."}],"html":"<p>…</p>"}

Reply with one line only: final word count + what you fixed in revision.`;
}

export async function queueAgentArticle(site, article) {
  const { ensureFixSchema } = await import('./sitefixer.mjs');
  await ensureFixSchema();
  const kit = typeof site.kit === 'string' ? JSON.parse(site.kit) : (site.kit || {});
  const meta = typeof article.meta === 'string' ? JSON.parse(article.meta) : (article.meta || {});
  const prompt = articleJobPrompt(site, article, kit.name || site.domain, meta)
    + (site.ops_brief ? `\n\nEDITOR'S BRIEF FROM CLIENT/OPS — follow this closely:\n${String(site.ops_brief).slice(0, 800)}` : '');
  await q(`INSERT INTO fix_jobs (order_id, kind, ref_id, label, prompt) VALUES (NULL,'article',$1::text,$2,$3)`,
    [String(article.id), `${site.domain}: ${article.keyword}`, prompt]);
  await q(`UPDATE content_articles SET status='agent' WHERE id=$1`, [article.id]);
}

// job finished → parse the agent's article.json, publish, record
export async function applyAgentArticle(articleId, payloadText) {
  const site = await one(
    `SELECT s.*, a.id AS aid FROM content_articles a JOIN content_sites s ON s.id=a.site_id WHERE a.id=$1`, [articleId]);
  if (!site) throw new Error('article not found');
  const article = await one('SELECT * FROM content_articles WHERE id=$1', [articleId]);
  const kit = typeof site.kit === 'string' ? JSON.parse(site.kit) : (site.kit || {});
  let out;
  try { out = JSON.parse(payloadText.slice(payloadText.indexOf('{'), payloadText.lastIndexOf('}') + 1)); }
  catch { throw new Error('agent article JSON parse failed'); }
  if (!out.title || !out.html) throw new Error('agent article missing title/html');
  // quality gate: thin content gets rejected back to the queue instead of
  // publishing something that can't rank — count real words in the body
  const words = out.html.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;
  if (words < 1100) throw new Error(`quality gate: only ${words} words — below the 1500-word target`);
  out.slug = out.slug || out.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70);
  out = withSchema(out, kit.name || site.domain, site.domain);
  const pub = await publishTo(site, article, out);
  const isLive = pub.status === 'publish';
  await q(`UPDATE content_articles SET status=$1, title=$2, slug=$3, body_html=$4, meta=$5, schema_json=$6, wp_post_id=$7, link=$9, published_at=now(), error=NULL WHERE id=$8`,
    [isLive ? 'published' : 'draft', out.title, out.slug, out.html,
     JSON.stringify({ metaDescription: out.metaDescription, answerFirst: out.answerFirst, via: 'agent' }),
     JSON.stringify(out.schemaJson), pub.postId, articleId, pub.link]);
  if (isLive && pub.link) {
    const inowKey = process.env.INDEXNOW_KEY;
    if (inowKey) await pingIndexNow(site.domain, [pub.link], inowKey).catch(() => {});
  }
  return { status: isLive ? 'published' : 'draft', link: pub.link };
}

export async function failAgentArticle(articleId, error) {
  await q(`UPDATE content_articles SET status='failed', error=$2 WHERE id=$1`,
    [articleId, String(error || 'agent job failed').slice(0, 300)]);
  // credential-looking failure → flag the site connection stale + notify
  const { looksLikeAuthFailure } = await import('./siteaccess.mjs');
  if (!looksLikeAuthFailure(error)) return;
  const site = await one(
    `SELECT s.id, s.domain, s.platform, s.access_status, c.email FROM content_articles a
     JOIN content_sites s ON s.id=a.site_id LEFT JOIN customers c ON c.id=s.customer_id
     WHERE a.id=$1`, [articleId]);
  if (!site || site.access_status === 'stale') return;
  await q(`UPDATE content_sites SET access_status='stale' WHERE id=$1`, [site.id]);
  if (site.email) {
    const { sendReconnectEmail } = await import('./mail.mjs');
    await sendReconnectEmail({ email: site.email, publicId: null, platform: site.platform, reason: String(error).slice(0, 200), domain: site.domain })
      .catch(e => console.error('[mail] reconnect:', e.message));
  }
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

// ---------- Shopify publishing (custom-app Admin API token) ----------
export async function publishShopify(site, article, written) {
  const { shop, accessToken } = site.creds || {};
  if (!shop || !accessToken) throw new Error('shopify not connected');
  const H = { 'X-Shopify-Access-Token': accessToken, 'Content-Type': 'application/json' };
  const API = `https://${shop}/admin/api/2024-10`;
  // first blog on the store is the default "News" blog — articles land there
  const blogs = await fetch(`${API}/blogs.json`, { headers: H, signal: AbortSignal.timeout(15000) }).then(r => r.json());
  const blog = blogs.blogs?.[0];
  if (!blog) throw new Error('no blog found on this Shopify store');
  const live = site.review_mode !== 'draft';
  const r = await fetch(`${API}/blogs/${blog.id}/articles.json`, {
    method: 'POST', headers: H, signal: AbortSignal.timeout(20000),
    body: JSON.stringify({ article: {
      title: written.title, body_html: written.html, handle: written.slug,
      summary_html: written.metaDescription, published: live, author: site.domain,
    } }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Shopify ${r.status}: ${JSON.stringify(j.errors || j).slice(0, 200)}`);
  return { postId: j.article?.id || null, link: `https://${shop}/blogs/${blog.handle}/${j.article?.handle || written.slug}`, status: live ? 'publish' : 'draft' };
}

// ---------- Joomla 4+ publishing (API token) ----------
export async function publishJoomla(site, article, written) {
  const { siteUrl, apiToken, catid } = site.creds || {};
  if (!siteUrl || !apiToken) throw new Error('joomla not connected');
  const live = site.review_mode !== 'draft';
  const base = siteUrl.replace(/\/+$/, '');
  const r = await fetch(`${base}/api/index.php/v1/content/articles`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json', Accept: 'application/vnd.api+json' },
    signal: AbortSignal.timeout(20000),
    body: JSON.stringify({ title: written.title, alias: written.slug,
      articletext: written.html, introtext: written.metaDescription || '',
      catid: +(catid || 2), state: live ? 1 : 0, language: '*' }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Joomla ${r.status}: ${JSON.stringify(j.errors || j).slice(0, 200)}`);
  return { postId: j.data?.id || null, link: `${base}/${written.slug}`, status: live ? 'publish' : 'draft' };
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

// ---------- static-site publishing: writes the article as a real HTML file
// into a mounted directory (any static host, S3 sync, or a repo the customer
// deploys). Serves static-site owners WordPress/Shopify can't — including us.
export function publishStatic(site, article, written) {
  const dir = site.static_dir;
  if (!dir) throw new Error('static publish dir not connected');
  const live = site.review_mode !== 'draft';
  const base = (site.static_base || '/blog/').replace(/\/?$/, '/');
  const esc = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // optional branded shell: if the customer drops _template.html into the
  // publish dir, articles render inside their own design instead of the bare
  // default. Placeholders: {{title}} {{meta}} {{content}} {{schema}} {{date}} {{url}}
  // — substitution is split/join (never regex) so $-signs in content survive.
  const sub = (tpl, key, val) => tpl.split(key).join(String(val ?? ''));
  const tplPath = join(dir, '_template.html');
  let html;
  const schemaTag = written.schemaJson ? `<script type="application/ld+json">${JSON.stringify(written.schemaJson)}</script>` : '';
  if (existsSync(tplPath)) {
    let tpl = readFileSync(tplPath, 'utf8');
    tpl = sub(tpl, '{{title}}', esc(written.title));
    tpl = sub(tpl, '{{meta}}', esc(written.metaDescription));
    tpl = sub(tpl, '{{content}}', written.html);
    tpl = sub(tpl, '{{schema}}', schemaTag);
    tpl = sub(tpl, '{{date}}', new Date().toISOString().slice(0, 10));
    tpl = sub(tpl, '{{url}}', `https://${site.domain}${base}${written.slug}/`);
    html = tpl;
  } else {
    html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>${esc(written.title)}</title><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="description" content="${esc(written.metaDescription)}">
${schemaTag}
</head><body><main style="max-width:46rem;margin:2rem auto;padding:0 1rem;font-family:system-ui,sans-serif;line-height:1.7">
<h1>${esc(written.title)}</h1>
${written.html}
</main></body></html>`;
  }
  const outDir = join(dir, written.slug);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'index.html'), html);
  // machine-readable index so the static site can render a post listing
  const idxPath = join(dir, 'index.json');
  let idx = [];
  try { idx = JSON.parse(readFileSync(idxPath, 'utf8')); } catch {}
  idx = idx.filter(p => p.slug !== written.slug);
  idx.unshift({ slug: written.slug, title: written.title, meta: written.metaDescription,
    url: `${base}${written.slug}/`, at: new Date().toISOString() });
  idx = idx.slice(0, 200);
  writeFileSync(idxPath, JSON.stringify(idx, null, 1));
  // branded listing page: regenerate <dir>/index.html from _index-template.html
  // ({{items}} = rendered cards, one per post) so the blog index is never stale
  const idxTplPath = join(dir, '_index-template.html');
  if (existsSync(idxTplPath)) {
    try {
      const idxTpl = readFileSync(idxTplPath, 'utf8');
      const cards = idx.map(p => {
        let card = `<a href="${p.url}" class="post-card"><span class="post-title">${esc(p.title)}</span><span class="post-meta">${esc(p.meta || '')}</span><span class="post-date">${String(p.at).slice(0, 10)}</span></a>`;
        return card;
      }).join('\n');
      writeFileSync(join(dir, 'index.html'), sub(idxTpl, '{{items}}', cards));
    } catch (e) { console.error('[static] index rebuild:', e.message); }
  }
  // sitemap injection: if a sitemap.xml sits alongside the blog dir's parent,
  // keep article URLs in it — insert-or-replace, idempotent
  try {
    const smPath = resolve(dir, '..', 'sitemap.xml');
    if (existsSync(smPath)) {
      let sm = readFileSync(smPath, 'utf8');
      const loc = `https://${site.domain}${base}${written.slug}/`;
      const entry = `  <url><loc>${loc}</loc><lastmod>${new Date().toISOString().slice(0, 10)}</lastmod><priority>0.7</priority></url>`;
      if (!sm.includes(`<loc>${loc}</loc>`)) {
        sm = sm.replace('</urlset>', `${entry}\n</urlset>`);
        writeFileSync(smPath, sm);
      }
    }
  } catch (e) { console.error('[static] sitemap:', e.message); }
  return { postId: null, link: `https://${site.domain}${base}${written.slug}/`, status: live ? 'publish' : 'draft' };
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

// pick the right publisher for a site's platform
async function publishTo(site, article, written) {
  const plat = site.platform || (site.wp_url ? 'wordpress' : site.webhook_url ? 'webhook' : 'manual');
  if (plat === 'wordpress' && site.wp_url) return publishWordPress(site, article, written);
  if (plat === 'shopify') return publishShopify(site, article, written);
  if (plat === 'joomla') return publishJoomla(site, article, written);
  if (plat === 'webhook' && site.webhook_url) return publishWebhook(site, article, written);
  if (plat === 'static') return publishStatic(site, article, written);
  if (plat === 'github' || plat === 'ftp' || plat === 'ghost' || plat === 'other') {
    // the agent already pushed (git), uploaded (lftp) or posted (Ghost Admin
    // API) the content — record the expected live URL
    const base = (site.static_base || `https://${site.domain}/blog`).replace(/\/+$/, '');
    return { postId: null, link: `${base}/${written.slug}/`, status: site.review_mode === 'draft' ? 'draft' : 'publish' };
  }
  // manual / nothing connected → park as draft for the customer to post
  return { postId: null, link: null, status: 'draft' };
}

// ---------- the daily worker pass ----------
export async function runDueArticles() {
  const due = await q(
    `SELECT a.*, s.domain, s.niche, s.kit, s.wp_url, s.wp_user, s.wp_app_password, s.webhook_url, s.review_mode, s.platform, s.access_enc, s.static_dir, s.static_base, s.ops_brief, s.id AS sid
     FROM content_articles a JOIN content_sites s ON s.id = a.site_id
     WHERE a.status='planned' AND a.scheduled_for <= CURRENT_DATE AND s.status='active' AND s.autopilot AND s.ops_gate
     ORDER BY a.scheduled_for LIMIT 3`);
  const { decData } = await import('./siteaccess.mjs');
  const results = [];
  for (const row of due) {
    const site = { id: row.sid, domain: row.domain, niche: row.niche, kit: row.kit, wp_url: row.wp_url, wp_user: row.wp_user, wp_app_password: row.wp_app_password, webhook_url: row.webhook_url, review_mode: row.review_mode, platform: row.platform, static_dir: row.static_dir, static_base: row.static_base, ops_brief: row.ops_brief };
    try { site.creds = row.access_enc ? decData(row.access_enc) : null; } catch { site.creds = null; }
    // Devin lane: queue the article for the fix runner instead of spending
    // per-call LLM credits — the operator's Devin subscription writes it.
    // github/ftp-connected sites ALWAYS use the agent lane: only the agent
    // can clone/commit/push or upload — there's no API to post to.
    if (process.env.ARTICLES_VIA_DEVIN === '1' || ['github', 'ftp', 'ghost', 'other'].includes(row.platform)) {
      await queueAgentArticle(site, row).catch(e => {
        q(`UPDATE content_articles SET status='failed', error=$2 WHERE id=$1`, [row.id, e.message.slice(0, 300)]);
      });
      results.push({ keyword: row.keyword, ok: true, status: 'agent-queued' });
      continue;
    }
    try {
      await q(`UPDATE content_articles SET status='writing' WHERE id=$1`, [row.id]);
      const written = await writeArticle(site, row);
      const pub = await publishTo(site, row, written);
      const isLive = pub.status === 'publish';
      await q(`UPDATE content_articles SET status=$1, title=$2, slug=$3, body_html=$4, meta=$5, schema_json=$6, wp_post_id=$7, link=$9, published_at=now(), error=NULL WHERE id=$8`,
        [isLive ? 'published' : 'draft', written.title, written.slug, written.html, JSON.stringify({ metaDescription: written.metaDescription, answerFirst: written.answerFirst, citations: written.researchCitations }), JSON.stringify(written.schemaJson), pub.postId, row.id, pub.link]);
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
    `SELECT title, link, keyword FROM content_articles
      WHERE site_id=$1 AND status='published' AND link IS NOT NULL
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
    for (const a of articles) lines.push(`- [${a.title || a.keyword}](${a.link})`);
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
