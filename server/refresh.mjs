// server/refresh.mjs — content refresh engine: detect decaying articles and
// rewrite them with fresh SERP research, updating the published post in place.
// Signals: age > 90 days, thin content, stats/years gone stale in the text.
import { q } from './db.mjs';
import { writeArticle, publishWebhook } from './contentengine.mjs';

const REFRESH_AGE_DAYS = 90;

// score an article for decay: 0 = fresh, higher = staler
export function decayScore(article) {
  let score = 0;
  const ageDays = (Date.now() - new Date(article.published_at || article.created_at).getTime()) / 86400000;
  if (ageDays > REFRESH_AGE_DAYS) score += 40;
  else if (ageDays > 45) score += 15;
  const words = (article.body_html || '').replace(/<[^>]+>/g, ' ').split(/\s+/).length;
  if (words < 900) score += 25; // thin content decays fastest
  const year = new Date().getFullYear();
  const html = article.body_html || '';
  // mentions an outdated year (e.g. "2023" when it's 2026)
  for (const y of html.matchAll(/\b(20[12]\d)\b/g)) {
    if (+y[1] < year - 1) { score += 20; break; }
  }
  return { score, ageDays: Math.round(ageDays), words };
}

// find articles due for refresh across all sites
export async function decayingArticles(limit = 5) {
  const rows = await q(
    `SELECT a.*, s.domain, s.niche, s.kit, s.wp_url, s.wp_user, s.wp_app_password, s.webhook_url, s.review_mode
       FROM content_articles a JOIN content_sites s ON s.id=a.site_id
      WHERE a.status='published' AND a.body_html IS NOT NULL
        AND s.autopilot IS TRUE
      ORDER BY a.published_at ASC LIMIT 60`);
  const due = [];
  for (const a of rows) {
    const d = decayScore(a);
    if (d.score >= 40) due.push({ ...a, decay: d });
    if (due.length >= limit) break;
  }
  return due;
}

// refresh one article: rewrite with fresh research, update post in place
export async function refreshArticle(article) {
  const site = {
    id: article.site_id, domain: article.domain, niche: article.niche, kit: article.kit,
    wp_url: article.wp_url, wp_user: article.wp_user, wp_app_password: article.wp_app_password,
    webhook_url: article.webhook_url, review_mode: 'publish', // refreshes go live — it's an existing live post
  };
  const written = await writeArticle(site, {
    keyword: article.keyword,
    meta: { refresh: true, priorLength: (article.body_html || '').length },
  });
  // update the existing WP post rather than creating a new one
  if (site.wp_url && article.wp_post_id) {
    const base = site.wp_url.replace(/\/+$/, '');
    const body = {
      title: written.title,
      content: written.html + schemaTag(written.schemaJson),
      status: 'publish',
    };
    const r = await fetch(`${base}/wp-json/wp/v2/posts/${article.wp_post_id}`, {
      method: 'POST', // WP REST uses POST for updates
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Basic ' + Buffer.from(`${site.wp_user}:${site.wp_app_password}`).toString('base64'),
      },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`WP update ${r.status}`);
  } else if (site.webhook_url) {
    await publishWebhook(site, article, written);
  }
  await q(
    `UPDATE content_articles SET body_html=$1, title=$2, schema_json=$3, refreshed_at=now(),
        meta = meta || $4::jsonb WHERE id=$5`,
    [written.html, written.title, JSON.stringify(written.schemaJson),
     JSON.stringify({ refreshed: true, refreshedFor: new Date().getFullYear() }), article.id]);
  return { keyword: article.keyword, title: written.title };
}

function schemaTag(schemaJson) {
  if (!schemaJson?.length) return '';
  return '\n<script type="application/ld+json">' + JSON.stringify(
    schemaJson.length === 1 ? schemaJson[0] : schemaJson) + '</script>';
}

// daily sweep: refresh up to 2 decaying articles
export async function refreshSweep() {
  const due = await decayingArticles(2);
  const out = [];
  for (const a of due) {
    try {
      const r = await refreshArticle(a);
      console.log(`[refresh] ${a.domain} — "${a.keyword}" rewritten (${a.decay.ageDays}d old, score ${a.decay.score})`);
      out.push(r);
    } catch (e) {
      console.error(`[refresh] ${a.keyword}:`, e.message);
    }
  }
  return out;
}
