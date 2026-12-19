// server/queue.mjs — order lifecycle: create → paid → queued → claimed by worker.
import crypto from 'node:crypto';
import { pool, q, one } from './db.mjs';
import { SKUS, matchDirs, checkoutUrlFor, ecomPrice } from './plans.mjs';
import { kitFromUrl, kitGaps, mergeKitInfo } from './kitgen.mjs';
import { auditSite, sampleCatalog } from './onpage.mjs';
import { offpageAudit } from './offpage.mjs';
import { solverConfigured } from '../src/captcha.mjs';

const pid = () => crypto.randomBytes(6).toString('base64url').toLowerCase();

// days > 0 drips submissions evenly across that many days (customer asked for
// the run spread over a week etc.). days = 0 → all runnable immediately.
export async function createOrder({ email, url, sku = 'growth', country = 'us', segments = [],
                                    days = 0, source = 'web', autoQueue = false, info: buyerInfo = null,
                                    prefetched = null, monitorAddon = false, reportAddon = false, products = null, buyer = null }) {
  const plan = SKUS[sku];
  if (!plan) throw new Error(`unknown sku ${sku}`);
  const { info, kit: rawKit } = prefetched || await kitFromUrl(url, { country, segments });
  // buyer-supplied details (pre-payment intake form) merge in BEFORE gap
  // analysis — so a complete form means the order never parks in needs_info
  const kit = buyerInfo ? mergeKitInfo(rawKit, buyerInfo) : rawKit;
  const gaps = kitGaps(kit);
  const dirs = plan.auditOnly ? [] : matchDirs({ country, segments, sku });
  // easiest-first: no-CAPTCHA + fewest-field dirs run first → quick live wins;
  // CAPTCHA/Google-signin dirs go last (they're the hardest to complete).
  const difficulty = d => (d.requires?.captcha ? 1000 : 0) + (d.requires?.googleSignin ? 500 : 0) + (d.fields || 10);
  dirs.sort((a, b) => difficulty(a) - difficulty(b) || (a.tier || 9) - (b.tier || 9));
  let audit = null;
  if (plan.auditOnly || plan.includesAudit || reportAddon) {
    const [a, off] = await Promise.all([
      auditSite(info.url).catch(e => ({ error: e.message })),
      offpageAudit(info.url).catch(() => null),
    ]);
    audit = { ...a, offpage: off };
    // ecom orders: audit real product/category pages too — the homepage pass
    // alone can't see catalog-scale gaps (missing Product schema etc.)
    if (plan.ecom && !a?.error) {
      const cat = await sampleCatalog(new URL(info.url).origin, Math.min(8, Math.max(4, Math.ceil((products || 25) / 100)))).catch(() => []);
      if (cat.length) {
        audit.catalog = cat;
        const base = (audit.fixPlan || []).length;
        cat.forEach((c, i) => audit.fixPlan.push(
          { step: base + i + 1, group: 'catalog', label: `${c.label} — ${c.page}`, status: 'fail', impact: '3pts', fix: c.fix }));
      }
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cust = (await client.query(
      `INSERT INTO customers (email) VALUES ($1)
       ON CONFLICT (email) DO NOTHING RETURNING id`, [email]))
      .rows[0] || (await client.query(`SELECT id FROM customers WHERE email=$1`, [email])).rows[0];
    // buyer details from the checkout form — first non-empty value wins so a
    // later order can fill gaps but never overwrites what we already have
    if (buyer?.name || buyer?.phone)
      await client.query(
        `UPDATE customers SET name=COALESCE(NULLIF($2,''),name), phone=COALESCE(NULLIF($3,''),phone) WHERE id=$1`,
        [cust.id, String(buyer.name || '').slice(0, 120), String(buyer.phone || '').slice(0, 40)]);
    const site = (await client.query(
      `INSERT INTO sites (customer_id, url, name, country, segments, kit, audit)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [cust.id, info.url, info.name, country, segments, JSON.stringify(kit),
       audit ? JSON.stringify(audit) : null])).rows[0];
    // hard kit gaps → order parks in needs_info until the buyer answers
    const startStatus = gaps.hard.length ? 'needs_info' : (autoQueue ? 'queued' : 'pending_payment');
    const order = (await client.query(
      `INSERT INTO orders (public_id, customer_id, site_id, sku, amount_cents, checkout_url, directories_count, days, source, status, kit_gaps, monitor_addon, product_count, report_addon)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id, public_id`,
      [pid(), cust.id, site.id, sku,
       plan.ecom ? ecomPrice(plan, products || 0) : plan.priceCents,
       checkoutUrlFor(sku), dirs.length,
       days, source, startStatus, JSON.stringify(gaps), monitorAddon, products || null, reportAddon])).rows[0];
    if (plan.whitelabel)
      await client.query(`UPDATE orders SET whitelabel=true WHERE id=$1`, [order.id]);
    // monitoring window per plan (live-link rechecks + drop alerts);
    // the Monitor add-on extends coverage to a year on the same site
    const monitorDays = Math.max(plan.monitorDays || 0, monitorAddon ? 365 : 0);
    if (monitorDays) {
      await client.query(`UPDATE sites SET monitor_until = GREATEST(COALESCE(monitor_until, now()), now() + make_interval(days => $2)) WHERE id=$1`,
        [site.id, monitorDays]);
    }
    for (const [i, d] of dirs.entries()) {
      // even spread across `days` + up to 30min jitter so dirs don't fire in bursts
      const offsetMs = days > 0
        ? Math.round((i / dirs.length) * days * 86400000 + Math.random() * 1800000)
        : null;
      await client.query(
        `INSERT INTO submissions (order_id, dir_name, domain, run_after)
         VALUES ($1,$2,$3, $4::timestamptz)
         ON CONFLICT (order_id, dir_name) DO NOTHING`,
        [order.id, d.name, d.domain,
         offsetMs === null ? null : new Date(Date.now() + offsetMs).toISOString()]);
    }
    await client.query('COMMIT');
    await q(`UPDATE leads SET converted=true WHERE email=$1`, [email.trim().toLowerCase()]).catch(() => {});
    // devin lane: pre-generate unique per-directory copy so the worker never
    // burns LLM credits on llmVariant — job lands while payment clears
    if (dirs.length) queueVariantsJob(order, kit, dirs).catch(() => {});
    return { order, kit, info, dirs };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

// Bulk import: rows of {email,url,sku?,country?,days?} — used when a customer
// pays and sends a spreadsheet of URLs. autoQueue=true → straight to 'queued'.
export async function bulkImport(rows, defaults = {}) {
  const results = [];
  for (const row of rows) {
    try {
      const { order, dirs } = await createOrder({
        email: row.email || defaults.email,
        url: row.url,
        sku: row.sku || defaults.sku || 'growth',
        country: row.country || defaults.country || 'us',
        segments: row.segments || defaults.segments || [],
        days: +(row.days ?? defaults.days ?? 0),
        source: defaults.source || 'excel',
        autoQueue: defaults.paid !== false,
      });
      results.push({ ok: true, publicId: order.public_id, url: row.url, dirs: dirs.length });
    } catch (e) {
      results.push({ ok: false, url: row.url, error: e.message });
    }
  }
  return results;
}

// customers.email needs a unique index for ON CONFLICT — ensure it exists.
export async function ensureCustomerIndex() {
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS customers_email_idx ON customers(email)`);
}

export async function markPaid(publicId, { autoStart = true } = {}) {
  // audit orders have nothing to run — paying unlocks the stored report.
  // orders with hard kit gaps park in needs_info until the buyer answers.
  const row = await one(
    `UPDATE orders SET paid = true,
        status = CASE
        WHEN sku IN ('audit','auditfix','monitor','siteguard','agency','guestposts','autopilot','autopilotpro','report','agreport') THEN 'done'
        WHEN $2 AND status = 'needs_info' THEN 'needs_info'
        WHEN $2 AND COALESCE(jsonb_array_length(kit_gaps->'hard'),0) = 0 THEN 'queued'
        WHEN $2 THEN 'needs_info'
        ELSE 'pending_payment' END,
        finished_at = CASE WHEN sku IN ('audit','auditfix','monitor','siteguard','agency','guestposts','autopilot','autopilotpro','report','agreport') THEN now() ELSE finished_at END
     WHERE public_id = $1 AND NOT paid RETURNING id, sku`, [publicId, autoStart]);
  // Agency seat: the subscription unlocks whitelabel + the portfolio view on
  // every order this customer runs.
  if (row?.sku === 'agency') {
    await q(`UPDATE customers SET is_agency=true
             WHERE id=(SELECT customer_id FROM orders WHERE id=$1)`, [row.id]).catch(() => {});
  }
  // standalone Site Guard: no CMS needed — a domain-only content_sites row
  // puts the order's site into the weekly crawl + visibility sweeps.
  if (row?.sku === 'siteguard') {
    const o = await one(
      `SELECT o.id, o.customer_id, s.url, s.name, s.kit FROM orders o JOIN sites s ON s.id=o.site_id WHERE o.id=$1`, [row.id]);
    if (o) {
      const domain = new URL(o.url).hostname.replace(/^www\./, '');
      const exists = await one('SELECT id FROM content_sites WHERE order_id=$1', [o.id]);
      if (!exists) await q(
        `INSERT INTO content_sites (customer_id, domain, niche, kit, order_id, autopilot, status)
         VALUES ($1,$2,$3,$4,$5,false,'active')`,
        [o.customer_id, domain, (o.kit?.categories || o.kit?.segments || [])[0] || null, JSON.stringify(o.kit || {}), o.id]);
    }
  }
  // PR Placements: this month's guest-post tasks appear on the dashboard the
  // moment payment lands — the sweep tops up future months while subscribed
  if (row?.sku === 'guestposts') {
    const { seedGuestPostTasks } = await import('./concierge.mjs');
    await seedGuestPostTasks(row.id).catch(() => {});
  }
  return !!row;
}

// Buyer supplies missing info (dashboard form) → merge into kit → re-check
// gaps → if clean, queue the order. Returns the new gap list.
export async function submitInfo(publicId, fields) {
  const row = await one(
    `SELECT o.id, o.status, o.paid, s.id AS site_id, s.kit FROM orders o JOIN sites s ON s.id=o.site_id
     WHERE o.public_id=$1`, [publicId]);
  if (!row) throw new Error('order not found');
  const kit = mergeKitInfo(row.kit || {}, fields);
  const gaps = kitGaps(kit);
  await q(`UPDATE sites SET kit=$2 WHERE id=$1`, [row.site_id, JSON.stringify(kit)]);
  // never queue unpaid work: needs_info → queued only once paid, else → pending_payment
  const next = await one(`UPDATE orders SET kit_gaps=$2::jsonb,
           status=CASE WHEN status='needs_info' AND paid AND COALESCE(jsonb_array_length($2::jsonb->'hard'),0)=0 THEN 'queued'
                       WHEN status='needs_info' AND COALESCE(jsonb_array_length($2::jsonb->'hard'),0)=0 THEN 'pending_payment'
                       ELSE status END
           WHERE id=$1 RETURNING status`, [row.id, JSON.stringify(gaps)]);
  return { gaps, queued: next.status === 'queued', status: next.status };
}

// Claim the oldest runnable order: queued or scheduled, with at least one
// submission whose run_after has passed. SKIP LOCKED = multi-worker safe.
export async function claimOrder() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const order = (await client.query(
      `UPDATE orders SET status='running', started_at=COALESCE(started_at, now())
       WHERE id = (SELECT o.id FROM orders o WHERE o.status IN ('queued','scheduled')
         AND EXISTS (SELECT 1 FROM submissions s WHERE s.order_id=o.id
           AND s.status='queued' AND (s.run_after IS NULL OR s.run_after <= now()))
         ORDER BY o.created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING *`)).rows[0];
    if (!order) { await client.query('COMMIT'); return null; }
    const site = (await client.query(`SELECT * FROM sites WHERE id=$1`, [order.site_id])).rows[0];
    const subs = (await client.query(
      `SELECT dir_name, domain, variant FROM submissions WHERE order_id=$1 AND status='queued'
         AND (run_after IS NULL OR run_after <= now()) ORDER BY id`, [order.id])).rows;
    await client.query('COMMIT');
    return { order, site, subs };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

// Pause/resume — paused orders are skipped by claimOrder. A running order
// gets paused=true; the worker notices between directories and parks it.
export async function pauseOrder(publicId) {
  const r = await one(
    `UPDATE orders SET status=CASE WHEN status IN ('queued','scheduled') THEN 'paused' ELSE status END,
            paused=true
     WHERE public_id=$1 AND status IN ('queued','scheduled','running') RETURNING status`, [publicId]);
  return r ? { ok: true, status: r.status === 'running' ? 'pausing' : 'paused' } : { ok: false };
}

export async function resumeOrder(publicId) {
  return !!(await one(
    `UPDATE orders SET status='queued', paused=false WHERE public_id=$1 AND status IN ('paused','queued','scheduled') RETURNING id`, [publicId]));
}

// Re-queue retryable submissions (transient failures, post-fix reruns).
// needs-manual retries only when a CAPTCHA solver is configured;
// paid-wall, blocked stay — retrying won't change them.
export async function retryFailed(publicId) {
  const retryable = ['failed', 'error-shown', 'unclear', 'no-form'];
  if (solverConfigured()) retryable.push('needs-manual');
  const n = await q(
    `UPDATE submissions SET status='queued', run_after=NULL
     WHERE order_id=(SELECT id FROM orders WHERE public_id=$1)
       AND status = ANY($2)
     RETURNING dir_name`, [publicId, retryable]);
  if (n.length) await one(`UPDATE orders SET status='queued', paused=false WHERE public_id=$1 RETURNING id`, [publicId]);
  return { retried: n.length };
}

// Force an order to run now: clear drip schedule, back to queued.
export async function runNow(publicId) {
  await q(`UPDATE submissions SET run_after=NULL
           WHERE order_id=(SELECT id FROM orders WHERE public_id=$1) AND status='queued'`, [publicId]);
  return !!(await one(`UPDATE orders SET status='queued' WHERE public_id=$1 AND status IN ('scheduled','pending_payment','queued') RETURNING id`, [publicId]));
}

// statuses a customer may see — shared by the push gate + auto-push
export const SHOWABLE = ['live', 'link_posted', 'pending_review', 'submitted', 'email-confirmed', 'already-listed'];

// queue a devin job that writes unique per-directory listing copy for the
// whole order — variants.json {"<dir name>":{title,tagline,short,medium,long}}
export async function queueVariantsJob(order, kit, dirs) {
  const { ensureFixSchema } = await import('./sitefixer.mjs');
  await ensureFixSchema();
  const ref = `var-${order.public_id}`;
  if (await one(`SELECT id FROM fix_jobs WHERE kind='variants' AND ref_id=$1 AND status IN ('queued','claimed')`, [ref])) return;
  const d = kit.descriptions || {};
  const prompt = `You write business directory listings. For the business below, write UNIQUE listing copy for EACH directory listed — different phrasing, structure and tone on every one so no two listings read alike.

BUSINESS:
name: ${kit.name || ''}
category: ${(kit.categories || []).join(', ')}
tagline: ${kit.tagline || ''}
short description: ${(d.short || '').slice(0, 200)}
medium description: ${(d.medium || d.long || '').slice(0, 400)}

DIRECTORIES (${dirs.length}): ${dirs.map(x => x.name).join(', ')}

Rules:
- No URLs, email addresses, or phone numbers in any description.
- Factual plain English — no hype ("best", "#1") unless quoted.
- Respect lengths: title ≤60 chars, tagline ≤80, short ≤120, medium ≤250, long ≤500.
- Vary the angle per directory type (review sites → trust/quality angle, catalogs → features, startup dirs → what it does + who for).

When finished, write variants.json in this directory — an object keyed by the EXACT directory names above:
{"<dir name>": {"title":"…","tagline":"…","short":"…","medium":"…","long":"…"}, …}`;
  await q(`INSERT INTO fix_jobs (order_id, step, label, prompt, kind, ref_id) VALUES ($1,NULL,$2,$3,'variants',$4)`,
    [order.id, `unique copy × ${dirs.length} dirs`, prompt, ref]);
}

export async function updateSubmission(orderId, dirName, entry) {
  await q(
    `UPDATE submissions SET status=$3, note=$4, account_email=$5, filled=$6, shot_path=$7, final_url=$8,
       check_url=COALESCE($9, check_url), attempts=attempts+1, updated_at=now(),
       visible = CASE WHEN (SELECT value FROM settings WHERE key='auto_push') = '1'
                      AND $3 = ANY($10::text[]) THEN true ELSE visible END
     WHERE order_id=$1 AND dir_name=$2`,
    [orderId, dirName, entry.status || 'unclear', (entry.note || '').slice(0, 500),
     entry.account?.email || null, JSON.stringify(entry.filled || []),
     entry.shot?.replace(/\\/g, '/') || null, entry.finalUrl || null, entry.listingUrl || null, SHOWABLE]);
}

export async function finishOrder(orderId) {
  const remaining = await one(
    `SELECT count(*)::int AS n FROM submissions WHERE order_id=$1 AND status='queued'`, [orderId]);
  if (remaining?.n > 0) {
    // more submissions scheduled for later days — park the order
    await q(`UPDATE orders SET status='scheduled' WHERE id=$1`, [orderId]);
  } else {
    await q(`UPDATE orders SET status='done', finished_at=now() WHERE id=$1`, [orderId]);
  }
}

// Monthly re-audit for Monitor-covered sites (standalone monitor orders,
// the Monitor checkout add-on, and the All-in-One bundle): re-run the audit
// when the stored one is 30+ days old, update it, alert if the score moved.
export async function reauditDue() {
  const sites = await q(
    `SELECT DISTINCT s.id, s.url, s.audit, o.public_id, o.id AS order_id
     FROM sites s JOIN orders o ON o.site_id=s.id
     WHERE (o.sku='monitor' OR o.monitor_addon OR o.sku='bundle') AND o.paid AND s.monitor_until > now()
       AND (s.audit IS NULL OR (s.audit->>'auditedAt')::timestamptz < now() - interval '30 days')
     LIMIT 3`);
  let done = 0;
  for (const s of sites) {
    const [a, off] = await Promise.all([
      auditSite(s.url).catch(() => null),
      offpageAudit(s.url).catch(() => null),
    ]);
    if (!a || a.error) continue;
    const audit = { ...a, offpage: off };
    const prev = s.audit?.score;
    await q(`UPDATE sites SET audit=$2::jsonb WHERE id=$1`, [s.id, JSON.stringify(audit)]);
    if (prev !== undefined && prev !== a.score) {
      const delta = a.score - prev;
      await q(`INSERT INTO alerts (order_id, level, message) VALUES ($1,$2,$3)`,
        [s.order_id, delta < 0 ? 'warn' : 'info',
         `Monthly re-audit: score ${prev} → ${a.score} (${delta >= 0 ? '+' : ''}${delta}).`]).catch(() => {});
    }
    done++;
  }
  return done;
}

export async function orderStatus(publicId) {
  const order = await one(
    `SELECT o.public_id, o.sku, o.status, o.paid, o.amount_cents, o.report_addon, o.directories_count, o.created_at, o.started_at, o.finished_at, o.kit_gaps, o.whitelabel,
            o.stripe_subscription,
            s.url AS site_url, s.name AS site_name, s.monitor_until, s.audit, s.competitors, s.kit, c.email, c.is_agency, c.referral_code, c.id AS cust_id
     FROM orders o JOIN sites s ON s.id=o.site_id JOIN customers c ON c.id=o.customer_id
     WHERE o.public_id=$1`, [publicId]);
  if (!order) return null;
  // an agency customer's orders are neutral-branded without the ops flag
  order.whitelabel = order.whitelabel || order.is_agency;
  if (order.status === 'pending_payment' || order.status === 'expired') {
    const co = await one(`SELECT checkout_url FROM orders WHERE public_id=$1`, [publicId]);
    order.checkout_url = co?.checkout_url || null;
  }
  // customers only see rows ops has pushed — in-flight work stays hidden,
  // failures never surface; the dashboard reads as "in progress" until pushed
  const submissions = await q(
    `SELECT dir_name, domain, status, note, shot_path, final_url, check_url, dofollow, live_at, variant, account_email, updated_at
     FROM submissions WHERE order_id=(SELECT id FROM orders WHERE public_id=$1) AND visible ORDER BY id`, [publicId]);
  const counts = {};
  for (const s of submissions) counts[s.status] = (counts[s.status] || 0) + 1;
  // progress numbers the customer CAN see before we push individual links:
  // how many submissions are underway vs planned — names/links stay hidden
  // until a row is verified + pushed from the admin side
  const pipe = await one(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE status NOT IN ('queued','paused','failed','dropped'))::int AS submitted,
            count(*) FILTER (WHERE status IN ('live','link_posted','already-listed'))::int AS live
       FROM submissions WHERE order_id=(SELECT id FROM orders WHERE public_id=$1)`, [publicId]);
  const pipeline = {
    planned: Math.max(pipe?.total || 0, order.directories_count || 0),
    submitted: pipe?.submitted || 0,
    live: pipe?.live || 0,
  };
  const alerts = await q(
    `SELECT level, message, created_at FROM alerts WHERE order_id=(SELECT id FROM orders WHERE public_id=$1) ORDER BY created_at DESC LIMIT 20`, [publicId]);
  const geo = await q(
    `SELECT g.day, g.named, g.total, g.provider, g.competitors, g.created_at FROM geo_checks g
     JOIN orders o ON o.id=g.order_id WHERE o.public_id=$1 ORDER BY g.created_at`, [publicId]);
  // unpaid audit orders only see the teaser — full report unlocks on payment
  if (['audit','auditfix','full','report','agreport'].includes(order.sku) && order.status === 'pending_payment' && order.audit) {
    order.audit = { score: order.audit.score, grade: order.audit.grade, summary: order.audit.summary, locked: true };
  }
  // verified-listings guarantee: minimum live links within 60 days of finish
  const g = SKUS[order.sku]?.guarantee;
  const guarantee = g && order.finished_at ? {
    target: g, live: counts.live || 0,
    deadlineAt: new Date(new Date(order.finished_at).getTime() + 60 * 864e5).toISOString(),
    met: (counts.live || 0) >= g,
  } : null;
  // weekly site-health crawl + AI-visibility trend for the linked
  // content_sites row — siteguard standalone, or folded into autopilot plans
  let guard = null;
  if (['siteguard','autopilot','autopilotpro'].includes(order.sku)) {
    const cs = await one(`SELECT id FROM content_sites WHERE order_id=(SELECT id FROM orders WHERE public_id=$1)`, [publicId]);
    if (cs) {
      const latest = await one(`SELECT score, issues, run_at, pages_checked FROM siteguard_checks WHERE site_id=$1 ORDER BY run_at DESC LIMIT 1`, [cs.id]).catch(() => null);
      const vis = await q(`SELECT score, created_at FROM visibility_checks WHERE site_id=$1 ORDER BY created_at DESC LIMIT 8`, [cs.id]).catch(() => []);
      guard = { latest, visibility: vis };
    }
  }
  // product-card detail: concierge work items (citations) + on-page fix runs
  const concierge = await q(
    `SELECT task, platform, status, proof_url, rating, done_at FROM concierge_tasks
     WHERE order_id=(SELECT id FROM orders WHERE public_id=$1) ORDER BY id`, [publicId]).catch(() => []);
  const fixes = await q(
    `SELECT step, label, action, status, detail, applied_at, verified_at FROM fix_runs
     WHERE order_id=(SELECT id FROM orders WHERE public_id=$1) ORDER BY step`, [publicId]).catch(() => []);
  // admin-gated on-page run — customer sees progress + the finished
  // before/after report (score, grade, per-check improvements)
  const onp = await one(
    `SELECT s.onpage FROM sites s JOIN orders o ON o.site_id=s.id WHERE o.public_id=$1`, [publicId]);
  const onpage = onp?.onpage && onp.onpage.status && onp.onpage.status !== 'idle' ? onp.onpage : null;
  // content autopilot: recent articles for the customer's card view
  const articles = ['autopilot', 'autopilotpro'].includes(order.sku)
    ? await q(
      `SELECT a.title, a.keyword, a.status, a.published_at
         FROM content_articles a JOIN content_sites cs ON cs.id=a.site_id
        WHERE cs.customer_id=$1 ORDER BY a.id DESC LIMIT 12`, [order.cust_id]).catch(() => [])
    : [];
  return { order, submissions, counts, pipeline, alerts, geo, guarantee, guard, concierge, fixes, onpage, articles };
}
