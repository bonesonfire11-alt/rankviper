// server/concierge.mjs — tier-1 manual fulfillment: for concierge SKUs the
// platforms that matter (Google Business, Bing Places, Yelp, Apple, Facebook,
// LinkedIn) plus the Wikidata entity are done by humans. This module creates
// the per-order checklist, pre-compiles every fact the operator needs, and
// exposes progress on the customer dashboard.
import { q, one } from './db.mjs';
import { SKUS } from './plans.mjs';

export async function ensureConciergeSchema() {
  await q(`CREATE TABLE IF NOT EXISTS concierge_tasks (
    id SERIAL PRIMARY KEY,
    order_id uuid REFERENCES orders(id),
    task TEXT NOT NULL,
    platform TEXT,
    status TEXT NOT NULL DEFAULT 'todo',   -- todo | doing | done | blocked
    notes TEXT,
    proof_url TEXT,
    created_at TIMESTAMPTZ DEFAULT now(),
    done_at TIMESTAMPTZ,
    rating NUMERIC, rating_at TIMESTAMPTZ,
    UNIQUE(order_id, task)
  )`);
  await q(`ALTER TABLE concierge_tasks ADD COLUMN IF NOT EXISTS rating NUMERIC`);
  await q(`ALTER TABLE concierge_tasks ADD COLUMN IF NOT EXISTS rating_at TIMESTAMPTZ`);
}

// the canonical tier-1 checklist — order matters, GBP first
const TIER1 = [
  { task: 'google_business', platform: 'Google Business Profile', hint: 'verify ownership (phone/video/postcard) — fill hours, categories, services, description from kit' },
  { task: 'bing_places', platform: 'Bing Places', hint: 'import from GBP if verified, else manual — feeds Copilot answers' },
  { task: 'apple_business', platform: 'Apple Business Connect', hint: 'needs Apple ID + business email — powers Apple Maps + Siri' },
  { task: 'yelp', platform: 'Yelp', hint: 'claim or create business page — phone verification required' },
  { task: 'facebook_page', platform: 'Facebook Page', hint: 'create/claim page, fill about, link website' },
  { task: 'linkedin_page', platform: 'LinkedIn Company Page', hint: 'create page with logo + tagline from kit' },
  { task: 'wikidata_entity', platform: 'Wikidata', hint: 'create entity: instance-of business, official website, founding year, socials — feeds knowledge graphs AI engines read' },
  { task: 'crunchbase', platform: 'Crunchbase', hint: 'free company profile — strong entity signal' },
  { task: 'trustpilot', platform: 'Trustpilot', hint: 'claim profile, verify domain — review velocity starts here' },
  { task: 'instagram', platform: 'Instagram Business', hint: 'convert/create business account linked to FB page' },
];

// data aggregators — the networks that feed hundreds of downstream apps
// (maps, in-car nav, voice assistants). BrightLocal sells these at $30 per
// network as an add-on; concierge plans get them included.
const AGGREGATORS = [
  { task: 'agg_foursquare', platform: 'Foursquare for Business', hint: 'foursquare.com/add — feeds hundreds of apps, voice search, and pin data' },
  { task: 'agg_dataaxle', platform: 'Data Axle (Infogroup)', hint: 'dataaxleusa.com business submission — the biggest US data aggregator; many small directories pull from it' },
  { task: 'agg_neustar', platform: 'Neustar/Localeze', hint: 'via a partner submission channel (e.g. iGlobal/Ezlocal pull Localeze data) — feeds telecom + 411 directories' },
  { task: 'agg_tomtom', platform: 'TomTom / GPS network', hint: 'business.tomtom.com listing — feeds in-car navigation systems' },
  { task: 'agg_osm', platform: 'OpenStreetMap', hint: 'add the business as a POI node — free, feeds Apple Maps + countless apps' },
];

export async function createConciergeChecklist(orderId) {
  await ensureConciergeSchema();
  for (const t of [...TIER1, ...AGGREGATORS]) {
    await q('INSERT INTO concierge_tasks (order_id, task, platform, notes) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [orderId, t.task, t.platform, t.hint]);
  }
  return TIER1.length + AGGREGATORS.length;
}

// fire checklists for paid concierge orders that lack one — called from
// maintenance. ON CONFLICT inside createConciergeChecklist makes this a
// top-up too: existing orders gain newly added tasks automatically.
export async function conciergeSweep() {
  await ensureConciergeSchema();
  const conciergeSkus = Object.keys(SKUS).filter(k => SKUS[k].concierge);
  const rows = await q(
    `SELECT o.id FROM orders o WHERE o.paid IS TRUE AND o.sku = ANY($1)`, [conciergeSkus]);
  for (const r of rows) await createConciergeChecklist(r.id);
  // NAP verification tasks: submissions that found an existing listing get a
  // human consistency check — mismatched NAP on an old listing is a real
  // ranking leak, not a free pass.
  await q(
    `INSERT INTO concierge_tasks (order_id, task, platform, notes)
       SELECT s.order_id, 'nap_check_' || lower(regexp_replace(s.dir_name, '[^a-zA-Z0-9]', '_', 'g')),
              s.dir_name || ' (existing listing)',
              'directory already lists this business — verify name/address/phone match the kit exactly; request a correction or merge if stale/duplicated'
       FROM submissions s JOIN orders o ON o.id=s.order_id
       WHERE o.paid AND o.sku = ANY($1) AND s.status = 'already-listed'
       ON CONFLICT DO NOTHING`, [conciergeSkus]);
  // PR placements: top up this month's guest-post tasks for active subs —
  // cancelled subscriptions stop seeding new months
  const gpOrders = await q(
    `SELECT o.id FROM orders o
      WHERE o.paid AND o.sku='guestposts' AND NOT COALESCE(o.sub_canceled, false)`);
  for (const r of gpOrders) await seedGuestPostTasks(r.id);
  return rows.length;
}

// PR placements: monthly guest-post work items. Task names carry the month
// so every billing cycle gets a fresh set; ON CONFLICT keeps it idempotent.
export async function seedGuestPostTasks(orderId) {
  await ensureConciergeSchema();
  const mk = new Date().toISOString().slice(0, 7);
  const per = SKUS.guestposts?.guestPosts || 2;
  for (let i = 1; i <= per; i++)
    await q('INSERT INTO concierge_tasks (order_id, task, platform, notes) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [orderId, `gp_${mk}_${i}`, 'Guest post — blog assigned when placed',
       'pitch + publish a guest post on a real niche-relevant blog (workbench → guest posts list); record the live URL as proof']);
}

// ── rating watch: completed review-platform tasks whose proof_url is the
// live listing get their rating scraped weekly (Trustpilot/Yelp embed
// aggregateRating JSON-LD). A drop fires an alert — that's monitoring GBP
// can't give us without the API. ──
const RATED = ['Yelp', 'Trustpilot'];
const RATING_RES = [
  /"ratingValue"\s*:\s*"?([\d.]+)"?/i,
  /aggregateRating[^}]*?ratingValue["'\s:]+([\d.]+)/i,
  /aria-label="([\d.]+) star/i,
];

export async function ratingSweep() {
  await ensureConciergeSchema();
  const rows = await q(
    `SELECT t.id, t.order_id, t.platform, t.proof_url, t.rating FROM concierge_tasks t
     WHERE t.status='done' AND t.proof_url IS NOT NULL AND t.platform = ANY($1)
       AND (t.rating_at IS NULL OR t.rating_at < now() - interval '7 days')`, [RATED]);
  let n = 0;
  for (const t of rows.slice(0, 6)) {
    try {
      const r = await fetch(t.proof_url, { signal: AbortSignal.timeout(15000), redirect: 'follow',
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0' } });
      if (!r.ok) continue;
      const html = await r.text();
      let rating = null;
      for (const re of RATING_RES) { const m = html.match(re); if (m) { rating = parseFloat(m[1]); break; } }
      if (!rating || rating > 5) continue;
      if (t.rating != null && rating < t.rating - 0.3) {
        await q(`INSERT INTO alerts (order_id, level, message) VALUES ($1,'warn',$2)`,
          [t.order_id, `review watch: ${t.platform} rating dropped ${t.rating} → ${rating}`]);
      }
      await q(`UPDATE concierge_tasks SET rating=$2, rating_at=now() WHERE id=$1`, [t.id, rating]);
      n++;
    } catch { /* scrape best-effort */ }
  }
  return n;
}

// everything the operator needs to do the work without asking the customer anything
export async function conciergeBrief(publicId) {
  const order = await one(
    `SELECT o.id, o.public_id, o.sku, s.kit, s.url, c.email FROM orders o
       JOIN sites s ON s.id=o.site_id JOIN customers c ON c.id=o.customer_id
      WHERE o.public_id=$1`, [publicId]);
  if (!order) throw new Error('order not found');
  const k = order.kit || {};
  const facts = {
    businessName: k.name,
    website: order.url,
    email: k.contact?.email || order.email,
    phone: k.contact?.phone || '(not provided — ask customer)',
    address: [k.contact?.address1, k.contact?.city, k.contact?.state, k.contact?.zip, k.contact?.country].filter(Boolean).join(', ') || '(not provided)',
    founded: k.founded, employees: k.employees,
    descriptionShort: k.descriptions?.short, descriptionLong: k.descriptions?.long,
    logo: k.assets?.logo,
    socials: k.socials,
    categories: k.categories || k.segments,
  };
  // pre-compiled wikidata entity facts — paste-ready
  const wikidata = {
    instanceOf: 'business',
    officialWebsite: order.url,
    inception: k.founded,
    officialName: k.name,
    description: k.descriptions?.short,
    sameAs: Object.values(k.socials || {}).filter(v => typeof v === 'string'),
  };
  return { facts, tasks, wikidata };
}

// customer-facing progress
export async function conciergeProgress(publicId) {
  const order = await one('SELECT id FROM orders WHERE public_id=$1', [publicId]);
  if (!order) return [];
  return q('SELECT task, platform, status, proof_url, done_at, rating FROM concierge_tasks WHERE order_id=$1 ORDER BY id', [order.id]);
}

// ops: update a task (POST /api/ops/concierge with OPS_KEY)
export async function updateTask(publicId, task, { status, notes, proofUrl }) {
  const order = await one('SELECT id FROM orders WHERE public_id=$1', [publicId]);
  if (!order) throw new Error('order not found');
  // guest-post tasks: the live URL IS the deliverable — the blog's domain
  // becomes the platform name customers see on their dashboard
  let platform = null;
  if (proofUrl && /^gp_/.test(task)) { try { platform = 'Guest post on ' + new URL(proofUrl).hostname.replace(/^www\./, ''); } catch {} }
  await q(
    `UPDATE concierge_tasks SET status=$3, notes=COALESCE($4, notes), proof_url=COALESCE($5, proof_url),
       platform=COALESCE($6, platform),
       done_at = CASE WHEN $3='done' THEN now() ELSE done_at END
     WHERE order_id=$1 AND task=$2`,
    [order.id, task, status, notes, proofUrl, platform]);
  return { ok: true };
}

// daily digest to the operator: verified work sitting unpushed. Customers
// never see hidden rows — this makes sure good work doesn't sit invisible
// because nobody clicked push. Throttled to once per ~20h via settings.
export async function pushDigestSweep() {
  const rows = await q(
    `SELECT o.public_id, s2.url AS site, count(*)::int AS n
       FROM submissions s JOIN orders o ON o.id=s.order_id JOIN sites s2 ON s2.id=o.site_id
      WHERE o.paid AND NOT s.visible
        AND s.status IN ('live','link_posted','pending_review','submitted','email-confirmed','already-listed')
      GROUP BY o.public_id, s2.url ORDER BY n DESC`);
  // on-page runs left mid-flight, and entitled autopilot sites never started
  const onp = await q(
    `SELECT o.public_id, s2.url AS site, s2.onpage->>'started_at' AS started
       FROM sites s2 JOIN orders o ON o.site_id=s2.id
      WHERE o.paid AND s2.onpage->>'status'='running'`).catch(() => []);
  const aps = await q(
    `SELECT cs.domain, c.email, o.public_id
       FROM content_sites cs JOIN customers c ON c.id=cs.customer_id
       JOIN orders o ON o.customer_id=c.id AND o.paid AND o.sku IN ('autopilot','autopilotpro')
      WHERE cs.autopilot AND NOT cs.ops_gate AND cs.status='active'`).catch(() => []);
  if (!rows.length && !onp.length && !aps.length) return 0;
  const last = await one(`SELECT value FROM settings WHERE key='push_digest_at'`).catch(() => null);
  if (last?.value && Date.now() - Date.parse(last.value) < 20 * 3600e3) return 0;
  await q(`INSERT INTO settings (key, value) VALUES ('push_digest_at', $1)
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [new Date().toISOString()]).catch(() => {});
  const { sendOps } = await import('./mail.mjs');
  const total = rows.reduce((a, r) => a + r.n, 0);
  const parts = [`RankViper — ops digest`];
  if (total) parts.push(`${total} listings waiting to push`);
  if (onp.length) parts.push(`${onp.length} on-page run(s) in flight`);
  if (aps.length) parts.push(`${aps.length} autopilot site(s) not started`);
  await sendOps({
    subject: `${parts[0]} — ${parts.slice(1).join(', ')}`,
    html: `${rows.length ? `<p style="font-size:14px;color:#3a463f">Verified submissions are done but still hidden from customers. Push them from the admin workbench:</p>
      <table style="font-size:13px;border-collapse:collapse">${rows.map(r =>
        `<tr><td style="padding:4px 14px 4px 0"><a href="https://rankviper.com/admin">${r.public_id}</a></td><td style="padding:4px 14px 4px 0;color:#67726a">${r.site}</td><td style="padding:4px 0"><b>${r.n}</b> ready</td></tr>`).join('')}</table>` : ''}
      ${onp.length ? `<p style="font-size:14px;color:#3a463f;margin-top:14px">On-page runs started but never marked done (customers see "in progress" until you press done):</p>
      <table style="font-size:13px;border-collapse:collapse">${onp.map(r =>
        `<tr><td style="padding:4px 14px 4px 0"><a href="https://rankviper.com/admin">${r.public_id}</a></td><td style="padding:4px 14px 4px 0;color:#67726a">${r.site}</td><td style="padding:4px 0">since ${String(r.started||'').slice(0,10)}</td></tr>`).join('')}</table>` : ''}
      ${aps.length ? `<p style="font-size:14px;color:#3a463f;margin-top:14px">Paid autopilot sites waiting for you to press start (articles won't generate until then):</p>
      <table style="font-size:13px;border-collapse:collapse">${aps.map(r =>
        `<tr><td style="padding:4px 14px 4px 0"><a href="https://rankviper.com/admin">${r.public_id}</a></td><td style="padding:4px 14px 4px 0;color:#67726a">${r.domain}</td><td style="padding:4px 0">${r.email}</td></tr>`).join('')}</table>` : ''}`,
  });
  return rows.length + onp.length + aps.length;
}
