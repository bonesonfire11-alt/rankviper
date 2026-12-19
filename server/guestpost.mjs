// server/guestpost.mjs — auto-publish lane for PR Placements (guestposts SKU).
// When a gp_YYYY-MM_N concierge task is due, this writes the article and
// publishes it to a real third-party platform via API:
//   Telegraph  — zero-auth, always available (telegra.ph createAccount/createPage)
//   Dev.to     — needs DEVTO_API_KEY, tech/dev-niche orders only
//   Hashnode   — needs HNODE_TOKEN + HNODE_PUB_ID
// Platforms without APIs (HubPages, Vocal, Medium) stay manual via the workbench.
// Accounts persist per order in gp_accounts so each customer gets a consistent
// author profile — same "accounts you own" model as directory logins.
import { q, one } from './db.mjs';
import { askText, llmConfigured, parseJSON } from '../src/llm.mjs';
import { updateTask } from './concierge.mjs';

export async function ensureGpSchema() {
  await q(`CREATE TABLE IF NOT EXISTS gp_accounts (
    id SERIAL PRIMARY KEY,
    order_id UUID NOT NULL,
    platform TEXT NOT NULL,
    token TEXT,
    profile_url TEXT,
    created_at TIMESTAMPTZ DEFAULT now(),
    UNIQUE(order_id, platform))`);
}

const UA = { 'Content-Type': 'application/json' };
const api = async (path, body) => {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      return await fetch(`https://api.telegra.ph/${path}`, { method: 'POST', headers: UA, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) }).then(r => r.json());
    } catch (e) { last = e; await new Promise(r => setTimeout(r, 1500 * (i + 1))); }
  }
  throw last;
};

// telegra.ph wants Node[] — minimal HTML→Node converter for the article body
function htmlToTelegraph(html) {
  const nodes = [];
  const strip = s => s.replace(/<[^>]+>/g, '').trim();
  const inline = s => {
    const out = []; let m; const re = /<(a|strong|b|em|i|code)\b([^>]*)>([\s\S]*?)<\/\1>/g;
    let last = 0;
    while ((m = re.exec(s))) {
      if (m.index > last) out.push(s.slice(last, m.index).replace(/<[^>]+>/g, ''));
      const tag = m[1] === 'a' ? 'a' : (m[1] === 'strong' || m[1] === 'b') ? 'b' : (m[1] === 'em' || m[1] === 'i') ? 'i' : 'code';
      const node = { tag, children: inline(m[3]) }; // recurse — nested <a> inside <em> must survive
      if (tag === 'a') {
        const href = /href="([^"]*)"/.exec(m[2])?.[1];
        if (href) node.attrs = { href };
        else { out.push(...inline(m[3]).map(c => typeof c === 'string' ? c : strip(m[3]))); last = re.lastIndex; continue; } // linkless <a> — keep text, drop wrapper
      }
      out.push(node); last = re.lastIndex;
    }
    if (last < s.length) out.push(s.slice(last).replace(/<[^>]+>/g, ''));
    return out.filter(c => c !== '');
  };
  const blockRe = /<(h2|h3|h4|p|li|blockquote)[^>]*>([\s\S]*?)<\/\1>/g;
  let m;
  while ((m = blockRe.exec(html))) {
    const tag = m[1] === 'h2' || m[1] === 'h3' ? 'h3' : m[1] === 'h4' ? 'h4' : m[1];
    const kids = inline(m[2]);
    if (kids.length) nodes.push({ tag, children: kids });
  }
  if (!nodes.length && strip(html)) nodes.push({ tag: 'p', children: [strip(html)] });
  return nodes;
}

function htmlToMarkdown(html) {
  return html
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/g, '\n## $1\n')
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/g, '\n### $1\n')
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/g, '- $1\n')
    .replace(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/g, '**$2**')
    .replace(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/g, '*$2*')
    .replace(/<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, '[$2]($1)')
    .replace(/<(p|ul|ol|blockquote|div)[^>]*>/g, '\n')
    .replace(/<\/(p|ul|ol|blockquote|div)>/g, '\n')
    .replace(/<[^>]+>/g, '').replace(/\n{3,}/g, '\n\n').trim();
}

async function telegraphAccount(orderId, authorName) {
  const existing = await one(`SELECT token FROM gp_accounts WHERE order_id=$1 AND platform='telegraph'`, [orderId]);
  if (existing) return existing.token;
  const r = await api('createAccount', { short_name: authorName.slice(0, 32) || 'Contributor', author_name: authorName });
  if (!r.ok) throw new Error('telegraph account: ' + JSON.stringify(r.error));
  await q(`INSERT INTO gp_accounts (order_id, platform, token) VALUES ($1,'telegraph',$2) ON CONFLICT (order_id,platform) DO UPDATE SET token=EXCLUDED.token`, [orderId, r.result.access_token]);
  return r.result.access_token;
}

async function publishTelegraph(order, title, html, authorName) {
  const token = await telegraphAccount(order.id, authorName);
  const r = await api('createPage', {
    access_token: token, title: title.slice(0, 256), author_name: authorName,
    content: htmlToTelegraph(html), return_content: false,
  });
  if (!r.ok) throw new Error('telegraph publish: ' + JSON.stringify(r.error));
  return r.result.url; // https://telegra.ph/…
}

async function publishDevTo(order, title, html) {
  const key = process.env.DEVTO_API_KEY;
  if (!key) throw new Error('no DEVTO_API_KEY');
  const r = await fetch('https://dev.to/api/articles', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'api-key': key },
    body: JSON.stringify({ article: { title, body_markdown: htmlToMarkdown(html), published: true, tags: ['business', 'seo', 'marketing'] } }),
    signal: AbortSignal.timeout(20000),
  }).then(r => r.json());
  if (!r.url) throw new Error('dev.to: ' + JSON.stringify(r.error || r).slice(0, 200));
  return r.url;
}

async function publishHashnode(order, title, html) {
  const token = process.env.HNODE_TOKEN, pub = process.env.HNODE_PUB_ID;
  if (!token || !pub) throw new Error('no Hashnode credentials');
  const r = await fetch('https://gql.hashnode.com/', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: token },
    body: JSON.stringify({ query: `mutation($input: PublishPostInput!){ publishPost(input:$input){ post{ url } } }`,
      variables: { input: { title, contentMarkdown: htmlToMarkdown(html), publicationId: pub, tags: [] } } }),
    signal: AbortSignal.timeout(25000),
  }).then(r => r.json());
  const url = r?.data?.publishPost?.post?.url;
  if (!url) throw new Error('hashnode: ' + JSON.stringify(r.errors || r).slice(0, 200));
  return url;
}

// pick the lane: dev.to for tech niches when keyed, hashnode when keyed,
// telegraph otherwise — it never fails for lack of credentials
function pickLane(kit) {
  const niche = ((kit.categories || []).join(' ') + ' ' + (kit.descriptions?.short || '')).toLowerCase();
  const tech = /software|saas|tech|app\b|developer|digital|it services|web\b/.test(niche);
  if (tech && process.env.DEVTO_API_KEY) return 'devto';
  if (process.env.HNODE_TOKEN && process.env.HNODE_PUB_ID) return 'hashnode';
  return 'telegraph';
}

// write the guest article: niche topic + one contextual link to the customer.
// Reuses the same answer-first writer style as content autopilot.
async function writeGuestArticle(order, kit, siteUrl) {
  const biz = kit.name || siteUrl;
  const cats = (kit.categories || []).join(', ') || 'local business';
  const topic = await askText(
    `Suggest ONE article topic for a guest post promoting ${biz} (${siteUrl}) — business categories: ${cats}. It must be genuinely useful to the platform's general readers (guide/how-to/explainer), with a natural place to cite the business. Return JSON {"keyword":"...","title":"..."}.`,
    { maxTokens: 300, system: 'Return only valid JSON.' });
  const t = parseJSON(topic?.text || '') || {};
  const keyword = t.keyword || `how to choose a ${cats.split(',')[0]}`;

  const res = await askText(`Write a complete guest article in HTML for the topic "${t.title || keyword}".

CONTEXT: it will be published on a third-party platform and includes ONE contextual link to ${biz} (${siteUrl}) — ${kit.descriptions?.short || cats}.

STRICT FORMAT:
1. Open with a direct 2-3 sentence answer to the question the title implies.
2. Then an <h2>-structured body, 900-1200 words: practical, specific, non-generic — real advice, numbers, steps.
3. Mention ${biz} naturally ONCE with a link <a href="${siteUrl}">${biz}</a> where it genuinely fits (example, local pick, source) — no hard selling, no keyword-stuffed anchor.
4. End with a short FAQ: 3 questions as <h3> with 2-3 sentence answers.
5. Output HTML body only: <p>, <h2>, <h3>, <ul>/<ol>, <strong>, <a href>.
6. Human voice — varied sentence lengths, no AI tells ("delve", "furthermore", "in today's fast-paced world"). Year is ${new Date().getFullYear()}.

Return JSON only: {"title":"...","metaDescription":"155 char","html":"<p>...</p>"}`,
    { maxTokens: 3600, system: 'You are an expert guest-post writer. Return only valid JSON.' });
  const out = parseJSON(res?.text || '');
  if (!out?.html) throw new Error('guest article JSON parse failed');
  const dom = siteUrl.replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '');
  if (!out.html.includes(dom)) {
    out.html += `\n<p>Contributed by <a href="${siteUrl}">${biz}</a>.</p>`;
  }
  return { ...out, keyword };
}

// publish a written article through the chosen lane — shared by the direct
// path (publishGpTask) and the devin-lane callback (fix job wrote article.json)
export async function publishGpArticle(orderRow, art) {
  const kit = typeof orderRow.kit === 'string' ? JSON.parse(orderRow.kit) : (orderRow.kit || {});
  const lane = pickLane(kit);
  const url = lane === 'devto' ? await publishDevTo(orderRow, art.title, art.html)
    : lane === 'hashnode' ? await publishHashnode(orderRow, art.title, art.html)
    : await publishTelegraph(orderRow, art.title, art.html, kit.name || 'Contributor');
  await updateTask(orderRow.public_id, orderRow.task, { status: 'done', proofUrl: url, notes: `auto-published via ${lane}: ${art.title}` });
  return { url, lane, title: art.title };
}

// write + publish one gp_ task and mark it done with the live URL.
export async function publishGpTask(orderRow) {
  const kit = typeof orderRow.kit === 'string' ? JSON.parse(orderRow.kit) : (orderRow.kit || {});
  const siteUrl = (orderRow.url || '').startsWith('http') ? orderRow.url : `https://${orderRow.url}`;
  const art = await writeGuestArticle(orderRow, kit, siteUrl);
  return publishGpArticle(orderRow, art);
}

// devin lane: the fixrunner's devin session writes the guest article (real
// research, better copy, zero LLM credits). article.json comes back through
// the fix-job done callback which publishes it via publishGpArticle.
export async function queueGpWriteJob(orderRow) {
  const { ensureFixSchema } = await import('./sitefixer.mjs');
  await ensureFixSchema();
  const ref = `gp-${orderRow.public_id}|${orderRow.task}`;
  if (await one(`SELECT id FROM fix_jobs WHERE kind='gp-article' AND ref_id=$1 AND status IN ('queued','claimed')`, [ref]))
    return { queued: true };
  const kit = typeof orderRow.kit === 'string' ? JSON.parse(orderRow.kit) : (orderRow.kit || {});
  const siteUrl = (orderRow.url || '').startsWith('http') ? orderRow.url : `https://${orderRow.url}`;
  const biz = kit.name || siteUrl;
  const cats = (kit.categories || []).join(', ') || 'business';
  const prompt = `You are a professional guest-post writer. Write ONE guest article for a real business — it will be published on a third-party platform and carry ONE contextual link to the business.

BUSINESS: ${biz} (${siteUrl})
WHAT THEY DO: ${(kit.descriptions?.short || cats).slice(0, 300)}
CATEGORIES: ${cats}

REQUIREMENTS:
1. Pick a genuinely useful topic for a general audience (guide / how-to / explainer) with a natural place to cite the business — research what performs in this niche.
2. Open with a direct 2-3 sentence answer to the question the title implies.
3. Then an <h2>-structured body, 900-1200 words: practical, specific, non-generic — real advice, numbers, steps.
4. Mention ${biz} naturally ONCE with a link <a href="${siteUrl}">${biz}</a> where it genuinely fits — no hard selling, no keyword-stuffed anchor.
5. End with a short FAQ: 3 questions as <h3> with 2-3 sentence answers.
6. HTML body only: <p>, <h2>, <h3>, <ul>/<ol>, <strong>, <a href>.
7. Human voice — varied sentence lengths, no AI tells ("delve", "furthermore", "in today's fast-paced world"). Year is ${new Date().getFullYear()}.

When finished, write article.json in this directory:
{"keyword":"the topic keyword","title":"article title","metaDescription":"155 char meta","html":"<p>...</p>"}`;
  await q(`INSERT INTO fix_jobs (order_id, step, label, prompt, kind, ref_id) VALUES ($1,NULL,$2,$3,'gp-article',$4)`,
    [orderRow.id, `guest post write — ${orderRow.task}`, prompt, ref]);
  return { queued: true };
}

// one due gp_ task per sweep: write → publish → mark done with the live URL.
// Manual fallback: on failure the task stays 'todo' for the workbench lane.
export async function guestPostSweep() {
  if (!llmConfigured() && process.env.GP_VIA_DEVIN === '0') return 0;
  await ensureGpSchema();
  const due = await q(
    `SELECT t.task, o.id, o.public_id, s.kit, s.url
       FROM concierge_tasks t JOIN orders o ON o.id=t.order_id JOIN sites s ON s.id=o.site_id
      WHERE t.status='todo' AND t.task ~ '^gp_' AND o.paid AND NOT o.sub_canceled
      ORDER BY t.id LIMIT 2`);
  let n = 0;
  for (const row of due) {
    try {
      // devin lane first — the agent writes better copy than the API models
      // and it costs no credits; GP_VIA_DEVIN=0 restores direct writing
      if (process.env.GP_VIA_DEVIN !== '0') {
        await queueGpWriteJob(row);
        await updateTask(row.public_id, row.task, { status: 'in-progress', notes: 'devin writing article' });
        n++;
        continue;
      }
      const r = await publishGpTask(row);
      console.log(`[gp] ${row.public_id} ${row.task} → ${r.lane}: ${r.url}`);
      n++;
    } catch (e) {
      console.error(`[gp] ${row.public_id} ${row.task} failed (stays manual):`, e.message);
      await q(`UPDATE concierge_tasks SET notes=COALESCE(notes,'') || ' [auto-publish failed: ' || $3 || ']' WHERE task=$2 AND order_id=$1`, [row.id, row.task, e.message.slice(0, 120)]).catch(() => {});
    }
  }
  return n;
}
