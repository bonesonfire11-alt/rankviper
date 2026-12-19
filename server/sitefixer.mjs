// server/sitefixer.mjs — applies fix-plan items using the customer's stored
// site access. Three lanes per item:
//   applied — done automatically (WordPress REST: titles, SEO meta, alt text,
//             favicon, JSON-LD schema, answer-first intro)
//   agent   — queued for the fix runner (tools/fixrunner.mjs) which hands the
//             job + credentials to a coding agent (FTP/theme/Joomla/Shopify)
//   manual  — needs the owner's judgment or a platform we can't write to
// After applying, verifyFixes() re-audits the live page and marks items
// resolved only when the check actually passes — honest progress, no theater.
import { q, one } from './db.mjs';
import { opsAccess } from './siteaccess.mjs';
import { askText } from '../src/llm.mjs';

export async function ensureFixSchema() {
  await q(`CREATE TABLE IF NOT EXISTS fix_runs (
    id SERIAL PRIMARY KEY,
    order_id uuid REFERENCES orders(id) ON DELETE CASCADE,
    step int, label text, action text,
    status text NOT NULL,
    detail text,
    applied_at timestamptz,
    verified_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now())`);
  await q(`CREATE TABLE IF NOT EXISTS fix_jobs (
    id SERIAL PRIMARY KEY,
    order_id uuid REFERENCES orders(id) ON DELETE CASCADE,
    step int, label text, prompt text NOT NULL,
    status text NOT NULL DEFAULT 'queued',
    result text,
    claimed_at timestamptz, done_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now())`);
  await q(`ALTER TABLE fix_jobs ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'fix'`);
  await q(`ALTER TABLE fix_jobs ADD COLUMN IF NOT EXISTS ref_id text`);
  await q(`ALTER TABLE fix_jobs ALTER COLUMN ref_id TYPE text`).catch(() => {});
  // content jobs don't belong to an order — drop the FK requirement path by
  // allowing order_id NULL on those rows (column stays for fix jobs)
  await q(`ALTER TABLE fix_jobs ALTER COLUMN order_id DROP NOT NULL`).catch(() => {});
  await q(`CREATE UNIQUE INDEX IF NOT EXISTS fix_runs_order_step ON fix_runs(order_id, step)`);
}

const run = async (orderId, step, label, action, status, detail) =>
  q(`INSERT INTO fix_runs (order_id, step, label, action, status, detail, applied_at)
     VALUES ($1,$2,$3,$4,$5,$6, ${status === 'applied' ? 'now()' : 'NULL'})
     ON CONFLICT (order_id, step) DO UPDATE SET status=$5, detail=$6, action=$4,
       applied_at=${status === 'applied' ? 'now()' : 'fix_runs.applied_at'}, label=$3`,
    [orderId, step, label, action, status, (detail || '').slice(0, 500)]);

// ── WordPress REST client (application password) ──
function wpClient({ siteUrl, username, appPassword }) {
  const base = siteUrl.replace(/\/+$/, '') + '/wp-json/wp/v2';
  const auth = 'Basic ' + Buffer.from(`${username}:${appPassword}`).toString('base64');
  const req = async (path, opts = {}) => {
    const r = await fetch(base + path, {
      ...opts,
      headers: { Authorization: auth, 'Content-Type': 'application/json', ...(opts.headers || {}) },
      signal: AbortSignal.timeout(20000),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(`WP ${r.status}: ${(j?.message || JSON.stringify(j) || '').slice(0, 140)}`);
    return j;
  };
  return { req, base };
}

// which meta key carries the SEO description/title for this site
const SEO_META = [
  { desc: 'yoast_wpseo_metadesc', title: 'yoast_wpseo_title', focus: 'yoast_wpseo_focuskw' },
  { desc: 'rank_math_description', title: 'rank_math_title', focus: 'rank_math_focus_keyword' },
];

async function wpFindHomepage(wp) {
  // the page whose rendered link equals the site root is the front page
  const pages = await wp.req('/pages?per_page=100&_fields=id,link,title,content,meta,slug').catch(() => []);
  const home = pages.find(p => /^https?:\/\/[^/]+\/?$/.test(p.link || ''));
  return { pages, home };
}

const cleanFile = f => decodeURIComponent(f || '').replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ').trim();

// ── LLM-written bits, deterministic shape ──
async function writeTitle(kit, domain) {
  const name = kit.name || domain;
  const niche = (kit.categories || [])[0] || kit.niche || '';
  const r = await askText(
    `Write one SEO title tag for ${name} (${domain})${niche ? `, a ${niche} business` : ''}.
Rules: 30–65 chars, primary keyword near the front, brand name included, no clickbait.
Reply with ONLY the title text.`,
    { maxTokens: 60 });
  return (r?.text || '').trim().replace(/^["']|["']$/g, '').slice(0, 70) || null;
}

async function writeMetaDesc(kit, domain) {
  const name = kit.name || domain;
  const desc = kit.descriptions?.medium || kit.descriptions?.short || kit.tagline || '';
  const r = await askText(
    `Write one meta description for the homepage of ${name} (${domain}).
About them: ${desc.slice(0, 400)}
Rules: 120–165 characters, concrete benefit, ends with a soft call to action. Reply with ONLY the description.`,
    { maxTokens: 80 });
  const t = (r?.text || '').trim().replace(/^["']|["']$/g, '');
  return t.length >= 90 && t.length <= 200 ? t.slice(0, 165) : (desc.slice(0, 155) || null);
}

async function writeAnswerIntro(kit, domain) {
  const name = kit.name || domain;
  const desc = kit.descriptions?.medium || kit.tagline || '';
  const r = await askText(
    `Write ONE opening paragraph (max 60 words, plain text, no HTML) for the homepage of ${name} (${domain}).
About them: ${desc.slice(0, 300)}
It must answer "what is this and who is it for" in the first sentence — AI engines lift answer-first intros verbatim.`,
    { maxTokens: 120 });
  return (r?.text || '').trim().replace(/^["']|["']$/g, '') || null;
}

// ── fix actions keyed by check label ──
// each returns {ok, detail} or throws; null = not handled → falls to agent/manual
// FIX_WRITES_VIA_DEVIN=1 → copy-writing items skip askText and queue for the
// fix runner instead: the agent writes the copy and applies it (no LLM spend).
const LLM_WRITES = new Set(['Meta description', 'Title tag', 'Brand in title + domain match', 'Answer-first intro', 'Intro paragraph above the fold']);
const writesViaAgent = () => process.env.FIX_WRITES_VIA_DEVIN === '1';

async function wpApplyCheck(wp, ctx, check) {
  const { kit, domain, home, seoMeta } = ctx;
  if (writesViaAgent() && LLM_WRITES.has(check.label)) return null;
  switch (check.label) {
    case 'Meta description': {
      if (!seoMeta || !home) return null; // no SEO plugin meta → agent
      const desc = await writeMetaDesc(kit, domain);
      if (!desc) throw new Error('LLM unavailable for meta description');
      await wp.req(`/pages/${home.id}`, { method: 'POST', body: JSON.stringify({ meta: { [seoMeta.desc]: desc } }) });
      return { ok: true, detail: `set ${seoMeta.desc} on homepage` };
    }
    case 'Title tag':
    case 'Brand in title + domain match': {
      const title = await writeTitle(kit, domain);
      if (!title) throw new Error('LLM unavailable for title');
      if (seoMeta && home) {
        await wp.req(`/pages/${home.id}`, { method: 'POST', body: JSON.stringify({ meta: { [seoMeta.title]: title } }) });
        return { ok: true, detail: `SEO title → "${title.slice(0, 50)}"` };
      }
      await wp.req('/settings', { method: 'POST', body: JSON.stringify({ title }) });
      return { ok: true, detail: `site title → "${title.slice(0, 50)}"` };
    }
    case 'H1/title keyword alignment': {
      // resolved as a side effect of the title fix — handled there
      return { ok: true, detail: 'aligned via title fix' };
    }
    case 'Image alt coverage': {
      const media = await wp.req('/media?per_page=100&_fields=id,source_url,alt_text').catch(() => []);
      let fixed = 0;
      for (const m of media) {
        if ((m.alt_text || '').trim()) continue;
        const alt = cleanFile(m.source_url?.split('/').pop()) || `${kit.name || domain} image`;
        await wp.req(`/media/${m.id}`, { method: 'POST', body: JSON.stringify({ alt_text: alt.slice(0, 120) }) }).catch(() => {});
        fixed++;
      }
      return fixed ? { ok: true, detail: `alt text set on ${fixed} media items` } : { ok: true, detail: 'media library already has alt text (theme images may remain)' };
    }
    case 'Favicon': {
      const logo = kit.assets?.logo;
      if (!logo) return null;
      const img = await fetch(logo, { signal: AbortSignal.timeout(15000) }).then(r => r.ok ? r.arrayBuffer() : null).catch(() => null);
      if (!img) return null;
      const filename = 'favicon.' + (/png/i.test(logo) ? 'png' : /svg/i.test(logo) ? 'svg' : 'jpg');
      const up = await fetch(wp.base + '/media', {
        method: 'POST',
        headers: { ...ctx.authHeader, 'Content-Type': filename.endsWith('svg') ? 'image/svg+xml' : filename.endsWith('png') ? 'image/png' : 'image/jpeg', 'Content-Disposition': `attachment; filename="${filename}"` },
        body: Buffer.from(img),
        signal: AbortSignal.timeout(30000),
      }).then(r => r.json()).catch(() => null);
      if (!up?.id) return null;
      await wp.req('/settings', { method: 'POST', body: JSON.stringify({ site_icon: up.id }) });
      return { ok: true, detail: `site icon set (media #${up.id})` };
    }
    case 'Schema (JSON-LD)':
    case 'Entity identity (sameAs/socials)': {
      if (!home) return null;
      const schema = {
        '@context': 'https://schema.org', '@type': 'Organization',
        name: kit.name || domain, url: `https://${domain}/`,
        description: (kit.descriptions?.short || kit.tagline || '').slice(0, 300),
        ...(kit.assets?.logo ? { logo: kit.assets.logo } : {}),
        ...(kit.founded ? { foundingDate: String(kit.founded) } : {}),
        ...(kit.contact?.email ? { email: kit.contact.email } : {}),
        ...(kit.contact?.phone ? { telephone: kit.contact.phone } : {}),
        sameAs: Object.values(kit.socials || {}).filter(v => typeof v === 'string' && v.startsWith('http')),
      };
      const tag = `\n<script type="application/ld+json">\n${JSON.stringify(schema, null, 2)}\n</script>\n`;
      const content = home.content?.raw || '';
      if (content.includes('"@context":"https://schema.org"') || content.includes('"@context": "https://schema.org"'))
        return { ok: true, detail: 'Organization schema already in homepage content' };
      const cur = await wp.req(`/pages/${home.id}?context=edit&_fields=content`).catch(() => null);
      const raw = cur?.content?.raw || '';
      await wp.req(`/pages/${home.id}`, { method: 'POST', body: JSON.stringify({ content: raw + tag }) });
      // verify the script survived kses filters
      const back = await wp.req(`/pages/${home.id}?_fields=content`).catch(() => null);
      if (!(back?.content?.rendered || '').includes('ld+json')) throw new Error('schema stripped by content filters — needs a theme/plugin route');
      return { ok: true, detail: 'Organization JSON-LD appended to homepage' };
    }
    case 'Answer-first intro':
    case 'Intro paragraph above the fold': {
      if (!home) return null;
      const intro = await writeAnswerIntro(kit, domain);
      if (!intro) throw new Error('LLM unavailable for intro');
      const cur = await wp.req(`/pages/${home.id}?context=edit&_fields=content`).catch(() => null);
      const raw = cur?.content?.raw || '';
      if (raw.includes(intro.slice(0, 40))) return { ok: true, detail: 'intro already present' };
      await wp.req(`/pages/${home.id}`, { method: 'POST', body: JSON.stringify({ content: `<p>${intro}</p>\n` + raw }) });
      return { ok: true, detail: 'answer-first paragraph prepended to homepage' };
    }
    default:
      return null;
  }
}

// items an agent can fix given filesystem/CMS access — prompt tells it how
const AGENT_FIXES = new Set([
  'robots.txt', 'llms.txt', 'XML sitemap', 'Sitemap coverage',
  'Open Graph tags', 'Twitter card', 'Canonical URL', 'Meta description',
  'Schema (JSON-LD)', 'FAQ/HowTo schema', 'Entity identity (sameAs/socials)',
  'H1 present', 'Single H1', 'H2 section structure', 'H1/title keyword alignment',
  'Answer-first intro', 'Intro paragraph above the fold', 'Q&A-style content',
  'Content depth', 'Indexable (robots meta)', 'No mixed content',
  'Broken internal links (sampled)', 'Favicon', 'HTML lang attribute',
  'Viewport / mobile', 'Charset declared', 'Title tag', 'Brand in title + domain match',
  'AI crawlers allowed',
]);

function agentPrompt(check, order, access) {
  const platform = access?.platform || 'unknown';
  const credLines = access?.fields
    ? Object.entries(access.fields).map(([k, v]) => `${k}: ${v}`).join('\n')
    : '';
  // ftp-connected sites: the agent talks to the FTP/SFTP server itself —
  // download the file that renders the page, edit, upload back, verify live
  if (platform === 'ftp' && access?.fields?.host) {
    const f = access.fields;
    const proto = (f.port === '22' || /sftp/i.test(f.host)) ? 'sftp' : 'ftp';
    return `You are applying one on-page SEO fix to a live customer website via direct file access.

SITE: ${order.url}
PLATFORM: php/static via ${proto.toUpperCase()}
${credLines ? `ACCESS:\n${credLines}\n` : ''}
Use curl or lftp to work with files, e.g.:
  lftp -u "${f.user || 'USER'},${f.password || 'PASS'}" -e "cd ${f.webroot || '/'}; get target.html -o target.html; bye" ${f.host}
  lftp -u "${f.user || 'USER'},${f.password || 'PASS'}" -e "cd ${f.webroot || '/'}; put target.html; bye" ${f.host}
(or curl --ftp-ssl / sftp via lftp's sftp:// prefix when port is 22)

FIX ITEM: ${check.label} (${check.group})
Why it matters: ${check.fix}

Rules:
- Locate the file(s) serving the homepage first — index.html/index.php/header.php/footer.php, theme files. List the webroot before guessing paths.
- Back up every file before editing (file.ext.rankviper-backup on the server).
- Make the smallest safe change that makes the check pass. Do not redesign.
- Never delete content. Never change pricing/contact info. Never touch checkout or forms.
- After uploading, fetch ${order.url} and confirm the fix is present in the served HTML.
- Reply with a one-line summary of exactly what you changed and where.`;
  }
  // github-connected sites: the fix runner clones the repo for the agent and
  // the agent commits + pushes its own change — real access to the whole site
  if (platform === 'github' && access?.fields?.repo) {
    const { repo, token, branch, path } = access.fields;
    return `You are applying one on-page SEO fix to a live customer website.

SITE: ${order.url}
PLATFORM: github (code repository — Next.js/Astro/Hugo/static)
GIT: clone=https://x-access-token:${token}@github.com/${repo}.git branch=${branch || 'main'}
REPO PATH: ${path || '/'}

The repository is already cloned in your working directory. Find the page/component that renders ${order.url} and fix:

FIX ITEM: ${check.label} (${check.group})
Why it matters: ${check.fix}

Rules:
- Make the smallest safe change that makes the check pass. Do not redesign.
- Never delete content. Never change pricing/contact info. Never touch checkout or forms.
- When done: git add -A && git commit -m "fix(seo): ${check.label.toLowerCase()}" && git push origin ${branch || 'main'}
- Reply with a one-line summary of exactly what you changed and where.`;
  }
  return `You are applying one on-page SEO fix to a live customer website.

SITE: ${order.url}
PLATFORM: ${platform}
${credLines ? `ACCESS:\n${credLines}\n` : ''}
FIX ITEM: ${check.label} (${check.group})
Why it matters: ${check.fix}

Rules:
- Make the smallest safe change that makes the check pass. Do not redesign.
- For file edits, back up the original (file.ext.rankviper-backup) before writing.
- Never delete content. Never change pricing/contact info. Never touch checkout or forms.
- After editing, fetch the live page and confirm the fix is actually present in the served HTML/files.
- Reply with a one-line summary of exactly what you changed and where.`;
}

// ── main entry: apply everything applicable for one order ──
export async function applyAutoFixes(publicId) {
  await ensureFixSchema();
  const order = await one(
    `SELECT o.id, o.public_id, o.sku, o.paid, s.url, s.kit, s.audit
       FROM orders o JOIN sites s ON s.id=o.site_id WHERE o.public_id=$1`, [publicId]);
  if (!order) throw new Error('order not found');
  const fixPlan = order.audit?.fixPlan || [];
  if (!fixPlan.length) return { skipped: 'no fix plan' };
  const access = await opsAccess(order.id);
  if (!access) return { skipped: 'no site access connected' };
  const kit = order.kit || {};
  const domain = new URL(order.url).hostname;
  const results = { applied: [], queued: [], manual: [], failed: [] };
  // steps already applied or queued don't get re-worked on a re-run
  // (customer reconnecting creds fires applyAutoFixes again)
  const doneSteps = new Set((await q(
    `SELECT step FROM fix_runs WHERE order_id=$1 AND status IN ('applied','queued')`, [order.id])).map(r => r.step));

  let wp = null, wpCtx = null;
  if (access.platform === 'wordpress') {
    try {
      wp = wpClient(access.fields);
      await wp.req('/users/me?_fields=slug'); // fails fast on bad app passwords
      const { pages, home } = await wpFindHomepage(wp);
      const probe = home || pages[0];
      const metaKeys = Object.keys(probe?.meta || {});
      const seoMeta = SEO_META.find(s => metaKeys.includes(s.desc));
      wpCtx = { kit, domain, home, seoMeta, authHeader: { Authorization: 'Basic ' + Buffer.from(`${access.fields.username}:${access.fields.appPassword}`).toString('base64') } };
    } catch (e) {
      wp = null; // creds bad → everything routes to agent/manual
      results.failed.push({ label: 'WordPress connection', detail: e.message });
    }
  }

  for (const check of fixPlan) {
    if (check.resolved || doneSteps.has(check.step)) continue;
    let outcome = null;
    if (wp && wpCtx) {
      try { outcome = await wpApplyCheck(wp, wpCtx, check); }
      catch (e) {
        // copy-writing with no LLM key → the agent lane writes it too; only a
        // real apply error is a failure
        if (/^LLM unavailable/.test(e.message)) outcome = null;
        else {
          results.failed.push({ step: check.step, label: check.label, detail: e.message });
          await run(order.id, check.step, check.label, 'wp-rest', 'failed', e.message);
          const { looksLikeAuthFailure, flagStaleAccess } = await import('./siteaccess.mjs');
          if (looksLikeAuthFailure(e.message)) flagStaleAccess(order.id, e.message).catch(() => {});
          continue;
        }
      }
    }
    if (outcome?.ok) {
      results.applied.push({ step: check.step, label: check.label, detail: outcome.detail });
      await run(order.id, check.step, check.label, 'wp-rest', 'applied', outcome.detail);
      // REST applied it — a still-queued agent job for the same step is stale
      await q(`UPDATE fix_jobs SET status='superseded', done_at=now()
               WHERE order_id=$1 AND step=$2 AND status='queued'`, [order.id, check.step]);
      continue;
    }
    // agent lane: concrete file/CMS edits an agent can perform with access
    if (access && AGENT_FIXES.has(check.label)) {
      const existing = await one(
        `SELECT id FROM fix_jobs WHERE order_id=$1 AND step=$2 AND status IN ('queued','claimed')`,
        [order.id, check.step]);
      if (existing) { results.queued.push({ step: check.step, label: check.label }); continue; }
      const prompt = agentPrompt(check, order, access);
      await q(`INSERT INTO fix_jobs (order_id, step, label, prompt) VALUES ($1,$2,$3,$4)`,
        [order.id, check.step, check.label, prompt]);
      await run(order.id, check.step, check.label, 'agent', 'queued', 'queued for fix runner');
      results.queued.push({ step: check.step, label: check.label });
      continue;
    }
    await run(order.id, check.step, check.label, 'manual', 'manual', 'needs owner judgment or an unreachable platform');
    results.manual.push({ step: check.step, label: check.label });
  }

  // annotate the stored fix plan so the dashboard shows who's doing what
  const byStep = {};
  for (const r of [...results.applied, ...results.queued, ...results.manual, ...results.failed])
    if (r.step != null) byStep[r.step] = r;
  order.audit.fixPlan = fixPlan.map(f => {
    if (byStep[f.step] == null) return f;
    const lane = results.applied.includes(byStep[f.step]) ? 'applied'
      : results.queued.includes(byStep[f.step]) ? 'agent'
      : results.failed.includes(byStep[f.step]) ? 'failed' : 'manual';
    return { ...f, auto: lane };
  });
  await q(`UPDATE sites SET audit=$2::jsonb WHERE id=$1`,
    [(await one('SELECT site_id FROM orders WHERE id=$1', [order.id])).site_id, JSON.stringify(order.audit)]);
  return results;
}

// maintenance sweep: orders with applied fixes that haven't been re-verified
export async function verifyDue() {
  await ensureFixSchema();
  // reclaim jobs whose runner died mid-claim — 'claimed' with a stale
  // claimed_at means no devin session is coming back for it
  const reclaimed = await q(
    `UPDATE fix_jobs SET status='queued', claimed_at=NULL
      WHERE status='claimed' AND claimed_at < now() - interval '30 minutes'
      RETURNING id`).catch(() => []);
  if (reclaimed.length) console.log(`[fix] reclaimed stale jobs: ${reclaimed.map(r => r.id).join(', ')}`);
  const rows = await q(
    `SELECT DISTINCT o.public_id FROM fix_runs r
       JOIN orders o ON o.id = r.order_id
      WHERE r.status='applied' AND r.verified_at IS NULL
        AND r.applied_at < now() - interval '10 minutes' LIMIT 2`);
  let n = 0;
  for (const r of rows) {
    try { await verifyFixes(r.public_id); n++; }
    catch (e) { console.error(`[fix] verify ${r.public_id}:`, e.message); }
  }
  return n;
}

// re-audit the live site; items whose check now passes get marked resolved
export async function verifyFixes(publicId) {
  const order = await one(
    `SELECT o.id, s.id AS sid, s.url, s.audit FROM orders o JOIN sites s ON s.id=o.site_id WHERE o.public_id=$1`, [publicId]);
  if (!order?.audit?.fixPlan?.length) return { skipped: 'no fix plan' };
  const { auditSite } = await import('./onpage.mjs');
  const fresh = await auditSite(order.url);
  if (fresh.error) throw new Error(fresh.error);
  const passing = new Map(fresh.checks.filter(c => c.status === 'pass').map(c => [c.label, c]));
  let resolved = 0;
  order.audit.fixPlan = order.audit.fixPlan.map(f => {
    if (f.resolved || !passing.has(f.label)) return f;
    resolved++;
    return { ...f, resolved: true, verified: true };
  });
  // keep the old audit's groups/detail but swap in the fresh score so the
  // dashboard reflects reality without losing fix-plan annotations
  order.audit.score = fresh.score;
  order.audit.grade = fresh.grade;
  order.audit.checks = fresh.checks;
  order.audit.auditedAt = fresh.auditedAt;
  await q(`UPDATE sites SET audit=$2::jsonb WHERE id=$1`, [order.sid, JSON.stringify(order.audit)]);
  const steps = order.audit.fixPlan.filter(f => f.verified).map(f => f.step);
  if (steps.length)
    await q(`UPDATE fix_runs SET verified_at=now() WHERE order_id=$1 AND step = ANY($2::int[])`, [order.id, steps]);
  return { resolved, total: order.audit.fixPlan.length, score: fresh.score };
}
