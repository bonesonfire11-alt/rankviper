// server/api.mjs — public API + static site + screenshot proof hosting.
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import multer from 'multer';
import xlsx from 'xlsx';
import 'dotenv/config';
import { initSchema } from './db.mjs';
import { ensureCustomerIndex, createOrder, markPaid, orderStatus, bulkImport, runNow, submitInfo, pauseOrder, resumeOrder, retryFailed, SHOWABLE } from './queue.mjs';
import { kitFromUrl } from './kitgen.mjs';
import { spunVariant } from '../src/variants.mjs';
import { SKUS, matchDirs, ecomPrice, recommendPlan, planMismatch } from './plans.mjs';
import { runGeoCheck } from './geo.mjs';
import { recheckOrder } from './recheck.mjs';
import { reviewLinks, reviewEmailTemplate } from './reviewpack.mjs';
import { buildOutreachPack } from './outreach.mjs';
import { launchKit, ecoPack, packPage } from './growthpack.mjs';
import { generateDrafts } from '../src/content.mjs';
import { auditSite } from './onpage.mjs';
import { offpageAudit } from './offpage.mjs';
import { ROOT, loadJSON } from '../src/state.mjs';
import { q, one } from './db.mjs';
import { sendReportEmail, sendOrderEmail, sendRecoveryEmail, sendClaimEmail, sendResetEmail } from './mail.mjs';
import { register, login, consumeClaim, createReset, consumeReset, createSession, sessionCustomer, destroySession, sessionCookie, customerOrders, customerReports, hashPassword, checkPassword } from './auth.mjs';

const app = express();

// --- Dodo/Stripe-style webhook: mark order paid. Raw body needed for HMAC.
app.post('/api/webhooks/payment', express.raw({ type: 'application/json' }), async (req, res) => {
  try {
    const secret = process.env.PAYMENT_WEBHOOK_SECRET;
    const body = req.body instanceof Buffer ? req.body : Buffer.from(JSON.stringify(req.body));
    if (secret) {
      const sig = req.headers['x-webhook-signature'] || req.headers['webhook-signature'] || '';
      const expect = crypto.createHmac('sha256', secret).update(body).digest('hex');
      if (!String(sig).includes(expect)) return bad(res, 401, 'bad signature');
    }
    const payload = JSON.parse(body.toString('utf8'));
    const publicId = payload?.metadata?.publicId || payload?.data?.metadata?.publicId || payload?.public_id;
    if (!publicId) return bad(res, 400, 'no publicId in payload');
    if (await markPaid(publicId)) provisionAndWelcome(publicId).catch(() => {});
    res.json({ ok: true });
  } catch (e) {
    bad(res, 400, e.message);
  }
});

// --- Stripe webhook: verify stripe-signature (t,v1 HMAC-SHA256), mark order paid
app.post('/api/webhooks/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
  try {
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    const body = req.body instanceof Buffer ? req.body : Buffer.from(JSON.stringify(req.body));
    if (secret) {
      const sigHeader = req.headers['stripe-signature'] || '';
      const t = (sigHeader.match(/t=(\d+)/) || [])[1];
      const v1 = (sigHeader.match(/v1=([a-f0-9]+)/) || [])[1];
      const expect = crypto.createHmac('sha256', secret).update(`${t}.${body.toString('utf8')}`).digest('hex');
      if (!t || v1 !== expect || Math.abs(Date.now() / 1000 - +t) > 300) return bad(res, 401, 'bad signature');
    }
    const evt = JSON.parse(body.toString('utf8'));
    if (evt.type === 'checkout.session.completed') {
      const publicId = evt.data?.object?.metadata?.publicId;
      if (publicId) {
        if (await markPaid(publicId)) provisionAndWelcome(publicId).catch(() => {});
        // name/phone Stripe collected on its own form → fill profile gaps
        const det = evt.data?.object?.customer_details || {};
        if (det.name || det.phone)
          await q(`UPDATE customers SET name=COALESCE(NULLIF($2,''),name), phone=COALESCE(NULLIF($3,''),phone)
                   WHERE id=(SELECT customer_id FROM orders WHERE public_id=$1)`,
            [publicId, String(det.name || '').slice(0, 120), String(det.phone || '').slice(0, 40)]).catch(() => {});
        // persist Stripe ids so the customer can self-serve billing later
        const sess = evt.data?.object || {};
        if (sess.customer || sess.subscription || sess.id)
          await q(`UPDATE orders SET checkout_session_id=COALESCE($2, checkout_session_id),
                   stripe_customer=COALESCE($3, stripe_customer),
                   stripe_subscription=COALESCE($4, stripe_subscription)
                   WHERE public_id=$1`,
            [publicId, sess.id || null, sess.customer || null, sess.subscription || null]).catch(() => {});
        // referral attribution: a redeemed promo code credits the referrer.
        // session.discounts / subscription.discount vary by API version — scan
        // both defensively and match the resolved code back to a customer.
        try {
          const key = process.env.STRIPE_SECRET_KEY;
          const H = { Authorization: `Bearer ${key}` };
          let promoIds = (sess.discounts || []).map(d => d.promotion_code || d).filter(Boolean);
          if (!promoIds.length && sess.subscription) {
            const sj = await fetch(`https://api.stripe.com/v1/subscriptions/${sess.subscription}`, { headers: H, signal: AbortSignal.timeout(10000) }).then(r => r.json()).catch(() => null);
            promoIds = [sj?.discount?.promotion_code, ...(sj?.discounts || []).map(d => d.promotion_code || d)].filter(Boolean);
          }
          for (const pid of promoIds.slice(0, 3)) {
            const pc = await fetch(`https://api.stripe.com/v1/promotion_codes/${pid}`, { headers: H, signal: AbortSignal.timeout(10000) }).then(r => r.json()).catch(() => null);
            const referrer = pc?.metadata?.referrer;
            if (pc?.code && referrer) {
              await q(`INSERT INTO alerts (order_id, level, message)
                       SELECT id, 'info', $2 FROM orders WHERE public_id=$1`,
                [publicId, `referral code ${pc.code} redeemed — credit $15 to referrer (customer ${String(referrer).slice(0, 8)}…)`]);
            }
          }
        } catch { /* attribution is best-effort */ }
      }
    } else if (evt.type === 'checkout.session.expired') {
      // abandoned checkout — mark it so stale pending_payment orders don't
      // linger as phantom rows in dashboards and admin counts
      const publicId = evt.data?.object?.metadata?.publicId;
      if (publicId) await q(`UPDATE orders SET status='expired' WHERE public_id=$1 AND NOT paid AND status='pending_payment'`, [publicId]);
    } else if (evt.type === 'invoice.paid') {
      // subscription renewal — extend the site's monitor window by a month.
      // Without this a paying Monitor customer silently loses coverage.
      const sub = evt.data?.object?.subscription;
      if (sub) {
        const o = await one(`SELECT id, site_id, billing_interval FROM orders WHERE stripe_subscription=$1`, [sub]);
        if (o) {
          await q(`UPDATE orders SET sub_canceled=false WHERE id=$1`, [o.id]).catch(() => {});
          const iv = o.billing_interval === 'year' ? '1 year' : '1 month';
          await q(`UPDATE sites SET monitor_until = GREATEST(COALESCE(monitor_until, now()), now()) + interval '${iv}' WHERE id=$1`, [o.site_id]).catch(() => {});
          // Site Guard renewal — re-activate the crawl row if it had lapsed
          await q(`UPDATE content_sites SET status='active' WHERE order_id=$1 AND status='cancelled'`, [o.id]).catch(() => {});
        }
      }
    } else if (evt.type === 'invoice.payment_failed') {
      const sub = evt.data?.object?.subscription;
      if (sub) {
        const o = await one(`SELECT id FROM orders WHERE stripe_subscription=$1`, [sub]);
        if (o) await q(`INSERT INTO alerts (order_id, level, message) VALUES ($1,'warn','Subscription payment failed — update your card via the billing link or monitoring lapses.')`, [o.id]).catch(() => {});
      }
    } else if (evt.type === 'customer.subscription.deleted') {
      // cancelled: let monitor_until lapse naturally; stop autopilot now so
      // a cancelled content plan doesn't keep publishing for free
      const sub = evt.data?.object?.id;
      if (sub) {
        const o = await one(`SELECT o.id, c.id AS cust_id FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.stripe_subscription=$1`, [sub]);
        if (o) {
          await q(`UPDATE orders SET sub_canceled=true WHERE id=$1`, [o.id]).catch(() => {});
          await q(`UPDATE content_sites SET autopilot=false WHERE customer_id=$1`, [o.cust_id]).catch(() => {});
          // standalone Site Guard — stop the weekly crawl immediately
          await q(`UPDATE content_sites SET status='cancelled' WHERE order_id=$1`, [o.id]).catch(() => {});
          // Agency seat cancelled — drop the flag; per-order whitelabel flags stay
          await q(`UPDATE customers SET is_agency=false WHERE id=$1`, [o.cust_id]).catch(() => {});
        }
      }
    }
    res.json({ received: true });
  } catch (e) { bad(res, 400, e.message); }
});

app.use(express.json({ limit: '256kb' }));
app.use('/tools', express.static(path.join(ROOT, 'web', 'tools')));
app.use(express.static(path.join(ROOT, 'web'), {
  setHeaders: (res, filePath) => {
    // HTML revalidates every load (cheap ETag check) so page edits ship
    // immediately; fingerprintable assets get a short cache.
    if (/\.(css|js|png|jpe?g|webp|svg|ico|woff2?)$/.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=3600');
    else res.setHeader('Cache-Control', 'no-cache');
  },
}));
app.use('/proof', express.static(path.join(ROOT, 'runs'), { maxAge: '1h' }));
app.use('/runs', express.static(path.join(ROOT, 'runs'), { maxAge: '1h' }));

const BASE = () => process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 4321}`;
const bad = (res, code, msg, extra) => res.status(code).json({ error: msg, ...(extra || {}) });
const OK_EMAIL = /^[^\s@]{1,64}@[^\s@]{1,200}\.[^\s@.]{2,}$/;
const OK_URL = u => { try { const x = new URL(/^https?:\/\//i.test(u) ? u : `https://${u}`); return /\./.test(x.hostname) && x.hostname.length > 3; } catch { return false; } };

// Stripe REST helper (no sdk)
async function stripeApi(path, opts = {}) {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  const r = await fetch(`https://api.stripe.com/v1${path}`, {
    ...opts,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded', ...(opts.headers || {}) },
    signal: AbortSignal.timeout(15000),
  });
  return r.json().catch(() => null);
}

// Stripe Checkout Session via REST (no sdk). Returns {url,id} or null.
// items: [{ amountCents, name, recurring }] — a subscription-mode session can
// carry one-time + recurring line items in a single combined payment (that is
// how the Monitor add-on is billed: plan once, Monitor monthly).
async function stripeCheckout({ publicId, email, items }) {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key || !items?.length) return null;
  const hasSub = items.some(i => i.recurring);
  const body = new URLSearchParams({
    mode: hasSub ? 'subscription' : 'payment',
    success_url: `${BASE()}/o/${publicId}?paid=1`,
    cancel_url: `${BASE()}/#pricing`,
    customer_email: email,
    'metadata[publicId]': publicId,
    // buyers can paste a referral/promo code at checkout
    allow_promotion_codes: 'true',
    // Stripe collects phone + billing name on its own form — webhook stores them
    'phone_number_collection[enabled]': 'true',
    'billing_address_collection': 'auto',
  });
  if (!hasSub) body.set('customer_creation', 'always');
  items.forEach((it, i) => {
    body.set(`line_items[${i}][quantity]`, String(it.qty || 1));
    body.set(`line_items[${i}][price_data][currency]`, 'usd');
    body.set(`line_items[${i}][price_data][unit_amount]`, String(it.amountCents));
    body.set(`line_items[${i}][price_data][product_data][name]`, `RankViper — ${it.name}`);
    if (it.recurring) body.set(`line_items[${i}][price_data][recurring][interval]`, it.interval || 'month');
  });
  const r = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const j = await r.json().catch(() => ({}));
  return j.url ? { url: j.url, id: j.id } : null;
}

// first payment for an email → auto-provision the account and mail the
// password + dashboard links. Returning customers just get a payment note —
// credentials are never re-sent or reset.
async function provisionAndWelcome(publicId) {
  const o = await one(
    `SELECT o.public_id, o.sku, o.amount_cents, o.status, o.created_at, c.email, c.name, s.url AS site_url
       FROM orders o JOIN customers c ON c.id=o.customer_id JOIN sites s ON s.id=o.site_id
     WHERE o.public_id=$1 AND o.paid`, [publicId]);
  if (!o) return;
  const { provisionAccount } = await import('./auth.mjs');
  const { created, password } = await provisionAccount(o.email);
  const { sendWelcomeEmail, sendPaidEmail, sendOps } = await import('./mail.mjs');
  if (created) await sendWelcomeEmail({ email: o.email, name: o.name, password, publicId, sku: o.sku }).catch(() => {});
  else await sendPaidEmail({ email: o.email, name: o.name, publicId, sku: o.sku }).catch(() => {});
  // ops: order received — plan, buyer, site, status so work can start
  sendOps({
    subject: `RankViper — Order paid: ${o.sku} $${((o.amount_cents || 0) / 100).toFixed(2)} — ${o.site_url}`,
    html: `
      <h2 style="margin:0 0 10px">New paid order</h2>
      <table style="font-size:14px;line-height:1.8">
        <tr><td style="color:#888;padding-right:14px">Order</td><td><b>${o.public_id}</b></td></tr>
        <tr><td style="color:#888;padding-right:14px">Plan</td><td><b>${SKUS[o.sku]?.name || o.sku}</b> — $${((o.amount_cents || 0) / 100).toFixed(2)}</td></tr>
        <tr><td style="color:#888;padding-right:14px">Site</td><td>${o.site_url}</td></tr>
        <tr><td style="color:#888;padding-right:14px">Buyer</td><td>${o.name || '—'} · ${o.email}</td></tr>
        <tr><td style="color:#888;padding-right:14px">Status</td><td>${o.status}</td></tr>
      </table>
      <p style="margin-top:16px"><a href="${BASE()}/admin" style="display:inline-block;background:#15803d;color:#fff;padding:10px 20px;border-radius:99px;text-decoration:none;font-weight:700">Open admin → work this order</a></p>
      <p style="color:#888;font-size:12px;margin-top:16px">Customer dashboard: ${BASE()}/o/${o.public_id}</p>`,
  }).catch(() => {});
}

// --- retry checkout: an expired Stripe session leaves a dead checkout_url.
// Re-mint a fresh session for unpaid orders so "Finish payment" always works.
app.post('/api/orders/:publicId/retry-checkout', async (req, res) => {
  try {
    if (freeLimited(req.headers['cf-connecting-ip'] || req.socket.remoteAddress, 20))
      return bad(res, 429, 'too many attempts — try later');
    const o = await one(
      `SELECT o.public_id, o.sku, o.status, o.monitor_addon, o.billing_interval, o.product_count, c.email
         FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.public_id=$1`,
      [req.params.publicId]);
    if (!o || !SKUS[o.sku]) return bad(res, 404, 'order not found');
    if (o.status !== 'pending_payment' && o.status !== 'expired')
      return bad(res, 400, 'order already paid');
    const annual = o.billing_interval === 'year' && SKUS[o.sku].annualCents;
    const items = [annual
      ? { amountCents: SKUS[o.sku].annualCents, name: `${SKUS[o.sku].name} (annual)`, recurring: true, interval: 'year' }
      : SKUS[o.sku].ecom
        ? { amountCents: ecomPrice(SKUS[o.sku], o.product_count || 0), name: `${SKUS[o.sku].name} — ~${o.product_count || '?'} products`, recurring: false }
        : { amountCents: SKUS[o.sku].priceCents, name: SKUS[o.sku].name, recurring: !!SKUS[o.sku].recurring }];
    if (o.monitor_addon) {
      items.push(annual
        ? { amountCents: SKUS.monitor.annualCents, name: `${SKUS.monitor.name} (annual)`, recurring: true, interval: 'year' }
        : { amountCents: SKUS.monitor.priceCents, name: SKUS.monitor.name, recurring: true });
    }
    const sess = await stripeCheckout({ publicId: o.public_id, email: o.email, items });
    if (!sess) return bad(res, 502, 'could not create checkout session');
    await q(`UPDATE orders SET checkout_url=$2, checkout_session_id=$3, status='pending_payment' WHERE public_id=$1`,
      [o.publicId, sess.url, sess.id]);
    res.json({ checkoutUrl: sess.url });
  } catch (e) { bad(res, 500, e.message); }
});

// --- public "state of AI citations" — anonymized aggregates across every
// geo check we've ever run. Powers /ai-stats/ — original data as marketing.
let aiStatsCache = { at: 0, data: null };
app.get('/api/ai-stats', async (_req, res) => {
  if (Date.now() - aiStatsCache.at < 300_000 && aiStatsCache.data) return res.json(aiStatsCache.data);
  try {
    const rows = await q(`SELECT named, total, answers, competitors FROM geo_checks WHERE total > 0`);
    const agg = { checks: rows.length, probes: 0, named: 0, engines: {}, sites: 0, competitorBeat: 0, compChecks: 0 };
    for (const g of rows) {
      agg.probes += g.total; agg.named += g.named;
      const a = g.answers || {};
      for (const [eng, n] of Object.entries(a.engineTotals || {})) {
        agg.engines[eng] = agg.engines[eng] || { named: 0, probed: 0 };
        agg.engines[eng].named += n;
        agg.engines[eng].probed += (a.engineProbed || {})[eng] || 0;
      }
      const comp = g.competitors || {};
      if (Object.keys(comp).length) {
        agg.compChecks++;
        const bestRival = Math.max(0, ...Object.values(comp).map(c => c.named || 0));
        if (bestRival > g.named) agg.competitorBeat++;
      }
    }
    const sites = await q(`SELECT count(DISTINCT order_id)::int n FROM geo_checks`);
    agg.sites = sites[0]?.n || 0;
    const out = {
      checksRun: agg.checks, sitesTracked: agg.sites, probes: agg.probes,
      mentionRate: agg.probes ? Math.round(agg.named / agg.probes * 100) : 0,
      engines: Object.fromEntries(Object.entries(agg.engines).map(([k, v]) =>
        [k, v.probed ? Math.round(v.named / v.probed * 100) : 0])),
      competitorOutranks: agg.compChecks ? Math.round(agg.competitorBeat / agg.compChecks * 100) : null,
      benchmarkedChecks: agg.compChecks,
    };
    aiStatsCache = { at: Date.now(), data: out };
    res.json(out);
  } catch (e) { bad(res, 500, e.message); }
});

// --- free SEO tools: no accounts, light per-IP rate limit
import { TOOLS } from './tools.mjs';
const toolHits = new Map();
setInterval(() => toolHits.clear(), 60000).unref();
app.post('/api/tools/:name', async (req, res) => {
  try {
    const tool = TOOLS[req.params.name];
    if (!tool) return bad(res, 404, 'unknown tool');
    const ip = req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '?';
    const key = `${ip}:${tool.ai ? 'ai' : 'util'}`;
    const n = (toolHits.get(key) || 0) + 1;
    toolHits.set(key, n);
    if (n > (tool.ai ? 8 : 40)) return bad(res, 429, 'rate limit — try again in a minute');
    const out = await tool.fn(req.body || {});
    res.json(out);
  } catch (e) {
    bad(res, 400, e.message);
  }
});
app.get('/api/tools', (_req, res) => res.json(Object.fromEntries(Object.entries(TOOLS).map(([k, t]) => [k, { label: t.label, desc: t.desc, cat: t.cat, ai: !!t.ai }]))));

// --- AI Visibility Score: the flagship free checker
import { visibilityScore } from './visibility.mjs';
app.post('/api/visibility', async (req, res) => {
  try {
    const ip = req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '?';
    const n = (toolHits.get(`${ip}:vis`) || 0) + 1;
    toolHits.set(`${ip}:vis`, n);
    if (n > 5) return bad(res, 429, 'rate limit — try again in a minute');
    res.json(await visibilityScore(req.body || {}));
  } catch (e) { bad(res, 400, e.message); }
});

// --- public stats: live directory counts so homepage numbers never go stale
let _pubStats = { at: 0, data: null };
app.get('/api/public/stats', async (_req, res) => {
  try {
    if (Date.now() - _pubStats.at < 300_000 && _pubStats.data) return res.json(_pubStats.data);
    const { verifiedDirs } = await import('./plans.mjs');
    const dirs = verifiedDirs();
    const countries = new Set();
    for (const d of dirs) for (const c of (d.countries || [])) if (c !== 'global') countries.add(c);
    // live proof counters — real numbers beat marketing adjectives
    const live = await one(`SELECT
        (SELECT count(*)::int FROM submissions WHERE status='live') AS verified,
        (SELECT count(*)::int FROM submissions WHERE shot_path IS NOT NULL) AS screenshots,
        (SELECT count(*)::int FROM submissions WHERE status='live' AND live_at > now() - interval '7 days') AS verified_week`).catch(() => ({}));
    // total catalog = agent-verified pool + alive&free hand-worked targets
    // (same definition the /directories/ page uses — never the inflated old number)
    const vd = new Set(dirs.map(d => d.domain));
    const manual = loadJSON('manual-targets.json', []);
    const extras = manual.filter(t => !vd.has(t.domain) && t.alive !== false && t.free !== false).length;
    _pubStats = { at: Date.now(), data: {
      directories: dirs.length + extras, agentVerified: dirs.length, countryPacks: countries.size,
      global: dirs.filter(d => d.countries?.includes('global')).length, ...live } };
    res.set('Cache-Control', 'public, max-age=300');
    res.json(_pubStats.data);
  } catch (e) { bad(res, 500, e.message); }
});

// --- free preview: paste URL → generated kit summary + matched directory counts
app.post('/api/preview', async (req, res) => {
  try {
    const { url, country = 'us', segments = [] } = req.body || {};
    if (!url) return bad(res, 400, 'url required');
    if (freeLimited(req.ip, 15)) return bad(res, 429, 'daily limit reached — come back tomorrow');
    const [{ info, kit }, site] = await Promise.all([kitFromUrl(url, { country, segments }), analyzeCached(url)]);
    const counts = {};
    for (const sku of Object.keys(SKUS)) counts[sku] = matchDirs({ country, segments, sku }).length;
    const sample = matchDirs({ country, segments, sku: 'growth' }).slice(0, 12).map(d => ({ name: d.name, tier: d.tier, da: d.da || null }));
    const variants = sample.slice(0, 4).map(d => ({ dir: d.name, ...spunVariant(kit, d.name) }));
    res.json({
      site: { name: info.name, url: info.url, description: info.description },
      // pre-checkout crawl — pages + ecommerce detection drive the plan card
      // badges and the recommendation line
      siteProfile: site || null,
      reco: site?.analyzed ? recommendPlan(site) : null,
      tagline: kit.tagline, counts, sample, variants,
      kitPreview: {
        name: kit.name, tagline: kit.tagline,
        shortDesc: kit.descriptions?.short, longDesc: kit.descriptions?.medium || kit.descriptions?.long,
        categories: kit.categories, keywords: kit.keywords,
        url: info.url, contactEmail: kit.contact?.email || null,
      },
    });
  } catch (e) {
    bad(res, 502, `couldn't read that site: ${e.message}`);
  }
});

// naive IP rate-limit for the free tier (in-memory; good enough at this scale)
const freeHits = new Map();
const freeLimited = (ip, max = 3) => {
  const now = Date.now(), h = (freeHits.get(ip) || []).filter(t => now - t < 86400000);
  freeHits.set(ip, [...h, now]);
  return h.length >= max;
};

// --- free SEO score teaser (full report = 'audit' SKU $99.99)
app.post('/api/audit', async (req, res) => {
  try {
    const { url } = req.body || {};
    if (!url) return bad(res, 400, 'url required');
    if (freeLimited(req.ip, 10)) return bad(res, 429, 'daily limit reached — come back tomorrow');
    const [a, off] = await Promise.all([auditSite(url), offpageAudit(url).catch(() => null)]);
    if (a.error) return bad(res, 502, a.error);
    const checks = a.checks.map(({ fix, ...c }) => ({ ...c, fixLocked: c.status !== 'pass' }));
    res.json({
      url: a.url, score: a.score, grade: a.grade, summary: a.summary, groups: a.groups,
      checks, lockedFixes: checks.filter(c => c.fixLocked).length, offpage: off,
      upsell: 'Starter — $47.99 · Complete (on+off-page) — $197 · Content Autopilot — $49.99/mo',
    });
  } catch (e) { bad(res, 500, e.message); }
});

// --- first-party analytics beacon: one row per (day, path, referrer). No
// cookies, no PII — just counts so we can see traffic + conversion sources.
const OK_PV_PATH = /^\/[a-zA-Z0-9\-_/]{0,120}$/;
app.post('/api/pv', async (req, res) => {
  try {
    const { p, r } = req.body || {};
    if (!OK_PV_PATH.test(p || '')) return res.json({ ok: true });
    let ref = '';
    try { ref = r ? new URL(r).hostname.slice(0, 80) : ''; } catch {}
    await q(`INSERT INTO pageviews (day, path, ref, hits) VALUES (current_date,$1,$2,1)
             ON CONFLICT (day, path, ref) DO UPDATE SET hits = pageviews.hits + 1`, [p, ref]);
    res.json({ ok: true });
  } catch { res.json({ ok: true }); }
});
// ops view: top paths + referrers for the last N days
app.get('/api/ops/stats', async (req, res) => {
  if (!opsOk(req)) return bad(res, 401, 'unauthorized');
  const days = Math.min(90, Math.max(1, +req.query.days || 30));
  const [paths, refs, daily, funnel, skuMix] = await Promise.all([
    q(`SELECT path, SUM(hits)::int hits FROM pageviews WHERE day > current_date - ($1)::int GROUP BY path ORDER BY 2 DESC LIMIT 40`, [days]),
    q(`SELECT ref, SUM(hits)::int hits FROM pageviews WHERE day > current_date - ($1)::int AND ref <> '' GROUP BY ref ORDER BY 2 DESC LIMIT 20`, [days]),
    q(`SELECT day::text, SUM(hits)::int hits FROM pageviews WHERE day > current_date - ($1)::int GROUP BY day ORDER BY day`, [days]),
    // where money leaks: audits run → orders created → paid, in the window
    q(`SELECT
         (SELECT count(*) FROM leads WHERE created_at > now() - ($1 || ' days')::interval)::int AS audits,
         (SELECT count(*) FROM orders WHERE created_at > now() - ($1 || ' days')::interval)::int AS orders,
         (SELECT count(*) FROM orders WHERE paid AND sku<>'free' AND created_at > now() - ($1 || ' days')::interval)::int AS paid,
         (SELECT count(*) FROM orders WHERE status='expired' AND created_at > now() - ($1 || ' days')::interval)::int AS expired`, [days]),
    q(`SELECT sku, count(*)::int n, count(*) FILTER (WHERE paid)::int paid FROM orders
       WHERE created_at > now() - ($1 || ' days')::interval GROUP BY sku ORDER BY 2 DESC`, [days]),
  ]);
  res.json({ days, paths, refs, daily, funnel: funnel[0], skuMix });
});

// --- pre-payment intake: scrape the site once, report which listing fields
// are missing — the checkout form collects them BEFORE payment instead of
// parking the order in needs_info afterwards. Cached 15min per URL so the
// order creation that follows doesn't scrape twice.
const precheckCache = new Map(); // url → { at, info, kit, gaps }
const siteanCache = new Map();   // url → { at, site } — page count + ecom detection, shared by preview/precheck
async function analyzeCached(url) {
  const hit = siteanCache.get(url);
  if (hit && Date.now() - hit.at < PRECHECK_TTL) return hit.site;
  const { analyzeSite } = await import('./sitean.mjs');
  const site = await analyzeSite(url).catch(() => null);
  siteanCache.set(url, { at: Date.now(), site });
  if (siteanCache.size > 200) siteanCache.delete(siteanCache.keys().next().value);
  return site;
}
const PRECHECK_TTL = 15 * 60_000;
async function precheckUrl(url, country = 'us', segments = []) {
  const key = `${url}|${country}`;
  const hit = precheckCache.get(key);
  if (hit && Date.now() - hit.at < PRECHECK_TTL) return hit;
  const { kitFromUrl, kitGaps } = await import('./kitgen.mjs');
  const { info, kit } = await kitFromUrl(url, { country, segments });
  const gaps = kitGaps(kit);
  const entry = { at: Date.now(), info, kit, gaps };
  precheckCache.set(key, entry);
  if (precheckCache.size > 200) precheckCache.delete(precheckCache.keys().next().value);
  return entry;
}
// friendly labels + placeholders per intake field
const FIELD_META = {
  business_name: { label: 'Business name', ph: 'Acme Inc' },
  description: { label: 'Business description', ph: 'what you do, who for, what makes you different — 2-3 sentences' },
  contact_email: { label: 'Contact email', ph: 'you@yourbusiness.com — used for listing verification emails' },
  phone: { label: 'Phone number', ph: '+1 555 123 4567 — required by Google Business, Yelp, Clutch…' },
  address_or_city: { label: 'Address or city', ph: 'street + city, or just city' },
  logo_url: { label: 'Logo URL', ph: 'https://…png — square, at least 250px' },
  contact_name: { label: 'Contact person', ph: 'first + last name' },
  social_profiles: { label: 'Social profiles', ph: 'facebook.com/you twitter.com/you — space separated' },
  founded_year: { label: 'Founded year', ph: 'e.g. 2019' },
  team_size: { label: 'Team size', ph: 'e.g. 1-10, 11-50' },
};
app.post('/api/precheck', async (req, res) => {
  try {
    const { url, country = 'us', segments = [], sku = 'bundle' } = req.body || {};
    if (!url || !OK_URL(url)) return bad(res, 400, 'that URL doesn\'t look right');
    if (freeLimited(req.ip, 30)) return bad(res, 429, 'daily limit reached');
    const [{ kit, gaps }, site] = await Promise.all([precheckUrl(url, country, segments), analyzeCached(url)]);
    const fields = [...new Set([...(gaps.hard || []), ...(gaps.soft || [])])]
      .map(f => ({ key: f, required: (gaps.hard || []).includes(f), ...(FIELD_META[f] || { label: f.replace(/_/g, ' '), ph: '' }) }));
    // how many real directories actually fit this site + each plan —
    // buyer sees the number BEFORE paying, matched to detected niche
    const detected = segments.length ? segments : (kit.categories || kit.segments || []);
    const { matchDirs } = await import('./plans.mjs');
    const matches = {};
    for (const s of ['starter', 'growth', 'offpage', 'full', 'bundle', 'ecombundle'])
      matches[s] = matchDirs({ country, segments: detected, sku: s }).length;
    // a few named platforms for the checkout line — specificity converts
    const sample = matchDirs({ country, segments: detected, sku })
      .slice(0, 5).map(d => ({ name: d.name, da: d.da || null }));
    res.json({ fields, complete: fields.length === 0, matches, niche: detected[0] || null, sample,
      siteProfile: site || null,
      reco: site?.analyzed ? recommendPlan(site) : null,
      mismatch: site?.analyzed ? planMismatch(sku, site) : null });
  } catch (e) { bad(res, 502, `couldn't scan that site — ${e.message}`); }
});

// --- create order (checkout happens on payment provider; see webhook below)
app.post('/api/orders', async (req, res) => {
  try {
    const { email, url, sku = 'starter', country = 'us', segments = [], days = 0, info: buyerInfo = null, addMonitor = false, addReport = false, billing = 'month', source = 'web', products = 0, name = '', phone = '' } = req.body || {};
    if (!email || !url) return bad(res, 400, 'email and url required');
    if (!OK_EMAIL.test(email)) return bad(res, 400, 'that email doesn\'t look right');
    if (!OK_URL(url)) return bad(res, 400, 'that URL doesn\'t look right — use your homepage, e.g. yoursite.com');
    if (!SKUS[sku]) return bad(res, 400, `sku must be one of ${Object.keys(SKUS).join(', ')}`);
    if (SKUS[sku].legacy) return bad(res, 400, 'that plan is no longer sold — pick a current plan');
    // Monitor is a checkout add-on to a paid plan — never a standalone purchase
    if (sku === 'monitor') return bad(res, 400, 'Monitor is a monthly add-on — choose a plan first, then add Monitor during checkout');
    if (addMonitor && (sku === 'free' || sku === 'audit' || SKUS[sku].priceCents === 0)) return bad(res, 400, 'Monitor can only be added to a paid plan');
    if (addReport && (['free', 'audit', 'report', 'agreport'].includes(sku) || SKUS[sku].priceCents === 0)) return bad(res, 400, 'the detailed report can only be added to a paid plan');
    // ecommerce plans price by catalog tier — product count picks the tier
    const qty = Math.max(0, Math.min(5000, Math.round(+products || 0)));
    if (SKUS[sku].ecom && !qty)
      return bad(res, 400, 'pick your catalog size — up to 100, 100-500, or 500+ products');
    if (freeLimited(req.ip, 20)) return bad(res, 429, 'daily order limit reached — contact us for bulk');
    // free lead-magnet: one per customer, capped per IP, auto-queued
    if (sku === 'free') {
      if (freeLimited(req.ip)) return bad(res, 429, 'free limit reached for today');
      const prior = await one(
        `SELECT 1 FROM orders o JOIN customers c ON c.id=o.customer_id WHERE c.email=$1 AND o.sku='free'`, [email]);
      if (prior) return bad(res, 409, 'free listings already claimed for this email');
    }
    // reuse the precheck scrape when the checkout form just ran it — saves a
    // full re-crawl and keeps the intake answers consistent
    let prefetched = null;
    try { prefetched = await precheckUrl(url, country, segments); } catch { /* scrape fresh inside createOrder */ }
    const siteProfile = await analyzeCached(url).catch(() => null); // cached — precheck usually just ran this
    const { order, dirs } = await createOrder({ email, url, sku, country, segments, source: String(source).slice(0, 60), siteProfile,
      days: Math.max(0, Math.min(30, +days || 0)), autoQueue: sku === 'free',
      info: buyerInfo, prefetched, monitorAddon: !!addMonitor, reportAddon: !!addReport, products: qty || null,
      buyer: { name: String(name || '').slice(0, 120), phone: String(phone || '').slice(0, 40) } });
    const totalCents = SKUS[sku].ecom ? ecomPrice(SKUS[sku], qty) : SKUS[sku].priceCents;
    if (totalCents === 0 || process.env.DEV_AUTO_PAID === '1') {
      if (await markPaid(order.public_id))
        provisionAndWelcome(order.public_id).catch(() => {});
    }
    let checkoutUrl = order.checkout_url;
    if (!checkoutUrl && totalCents > 0) {
      const annual = billing === 'annual' && SKUS[sku].recurring && SKUS[sku].annualCents;
      const items = [annual
        ? { amountCents: SKUS[sku].annualCents, name: `${SKUS[sku].name} (annual)`, recurring: true, interval: 'year' }
        : SKUS[sku].ecom
          ? { amountCents: totalCents, name: `${SKUS[sku].name} — ~${qty} products`, recurring: false }
          : { amountCents: SKUS[sku].priceCents, name: SKUS[sku].name, recurring: !!SKUS[sku].recurring }];
      // env-provided checkout URLs can't combine line items — when one is set,
      // the add-on is skipped rather than silently unbilled
      if (addMonitor && !order.checkout_url) {
        items.push(annual
          ? { amountCents: SKUS.monitor.annualCents, name: `${SKUS.monitor.name} (annual)`, recurring: true, interval: 'year' }
          : { amountCents: SKUS.monitor.priceCents, name: SKUS.monitor.name, recurring: true });
      }
      // detailed report add-on — one-off $4.99 line item (cheaper than the
      // $14.99 standalone SKU on purpose: checkout sweetener, not a re-price)
      if (addReport && !order.checkout_url) {
        items.push({ amountCents: 499, name: `${SKUS.report.name} (add-on)`, recurring: false });
      }
      const sess = await stripeCheckout({ publicId: order.public_id, email, items }).catch(() => null);
      if (sess) {
        checkoutUrl = sess.url;
        await q(`UPDATE orders SET checkout_url=$2, checkout_session_id=$3, billing_interval=$4 WHERE public_id=$1`,
          [order.public_id, sess.url, sess.id, annual ? 'year' : 'month']).catch(() => {});
      }
    }
    sendOrderEmail({ email, publicId: order.public_id, sku }).catch(() => {});
    res.json({
      publicId: order.public_id,
      directories: dirs.length,
      dashboard: `${BASE()}/o/${order.public_id}`,
      checkoutUrl,
      devAutoPaid: process.env.DEV_AUTO_PAID === '1',
    });
  } catch (e) {
    bad(res, 500, e.message);
  }
});

// --- customer dashboard data
// dashboards poll this every 5s — a 3s cache keeps Neon load flat while
// still updating fast enough to read as live
const statusCache = new Map();
app.get('/api/orders/:publicId', async (req, res) => {
  const hit = statusCache.get(req.params.publicId);
  if (hit && Date.now() - hit.t < 3000) return res.json(hit.data);
  const data = await orderStatus(req.params.publicId);
  if (!data) return bad(res, 404, 'order not found');
  statusCache.set(req.params.publicId, { t: Date.now(), data });
  res.json(data);
});

// --- self-serve billing: Stripe customer portal for subscription orders
// (Monitor add-on, Content Autopilot). The dashboard link is the auth —
// publicId is unguessable, same model as the rest of /o/ endpoints.
app.post('/api/orders/:publicId/billing-portal', async (req, res) => {
  try {
    const o = await one(`SELECT stripe_customer FROM orders WHERE public_id=$1`, [req.params.publicId]);
    if (!o?.stripe_customer) return bad(res, 404, 'no subscription on this order');
    const sess = await stripeApi('/billing_portal/sessions', {
      method: 'POST',
      body: new URLSearchParams({ customer: o.stripe_customer, return_url: `${BASE()}/o/${req.params.publicId}` }),
    });
    if (!sess?.url) return bad(res, 502, 'billing portal unavailable — email us to cancel');
    res.json({ url: sess.url });
  } catch (e) { bad(res, 500, e.message); }
});

// --- downloadable PDF report — the paid deliverable agencies resell.
// Whitelabel orders get neutral branding automatically.
app.get('/api/orders/:publicId/report.pdf', async (req, res) => {
  try {
    const { orderPdf } = await import('./pdfreport.mjs');
    const r = await orderPdf(req.params.publicId);
    if (!r) return bad(res, 404, 'order not found');
    if (r.error) return bad(res, 402, r.error);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${r.name}"` });
    res.send(Buffer.from(r.pdf));
  } catch (e) { bad(res, 500, e.message); }
});

// --- submissions CSV export — the "report with logins" incumbents charge
// for. Includes the account email used per directory (we own the catch-all
// mailbox, so account recovery is always possible — customer keeps the keys).
app.get('/api/orders/:publicId/submissions.csv', async (req, res) => {
  try {
    const o = await one(`SELECT id, paid FROM orders WHERE public_id=$1`, [req.params.publicId]);
    if (!o) return bad(res, 404, 'order not found');
    if (!o.paid) return bad(res, 402, 'payment required');
    const rows = await q(
      `SELECT dir_name, domain, status, account_email, final_url, check_url, dofollow, live_at, last_checked, note, updated_at
       FROM submissions WHERE order_id=$1 AND visible ORDER BY dir_name`, [o.id]);
    const escCsv = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const csv = ['directory,domain,status,account_email,listing_url,verified_url,dofollow,live_at,last_checked,note']
      .concat(rows.map(r => [r.dir_name, r.domain, r.status, r.account_email, r.final_url, r.check_url,
        r.dofollow ? 'yes' : 'no', r.live_at, r.last_checked, r.note].map(escCsv).join(',')))
      .join('\r\n');
    res.set({ 'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="rankviper-submissions-${req.params.publicId}.csv"` });
    res.send(csv);
  } catch (e) { bad(res, 500, e.message); }
});

// --- portfolio: every order under the same customer — the agency multi-client
// view. Access = knowing any of the customer's publicIds (same trust as /o/).
app.get('/api/orders/:publicId/portfolio', async (req, res) => {
  try {
    const o = await one(
      `SELECT o.customer_id, c.is_agency FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.public_id=$1`,
      [req.params.publicId]);
    if (!o) return bad(res, 404, 'order not found');
    const orders = await q(
      `SELECT o.public_id, o.sku, o.status, o.paid, s.url, o.created_at,
              (SELECT count(*) FROM submissions sm WHERE sm.order_id=o.id AND sm.status='live' AND sm.visible)::int AS live
       FROM orders o JOIN sites s ON s.id=o.site_id
       WHERE o.customer_id=$1 AND o.sku <> 'free'
       ORDER BY o.created_at DESC LIMIT 100`, [o.customer_id]);
    res.json({ isAgency: o.is_agency, orders });
  } catch (e) { bad(res, 500, e.message); }
});

// --- referral: paid customers get a personal Stripe promo code — the buyer
// enters it at checkout (allow_promotion_codes) for $15 off; the webhook
// resolves redemption back to the referrer for a $15 service credit.
app.get('/api/orders/:publicId/referral', async (req, res) => {
  try {
    const o = await one(
      `SELECT o.id, o.paid, c.id AS cust_id, c.referral_code
         FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.public_id=$1`,
      [req.params.publicId]);
    if (!o) return bad(res, 404, 'order not found');
    if (!o.paid) return bad(res, 402, 'referral codes unlock after payment');
    if (o.referral_code) return res.json({ code: o.referral_code, off: '$15', credit: '$15' });
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) return bad(res, 503, 'referrals unavailable');
    const code = `RV-${req.params.publicId.replace(/-/g, '').slice(-8).toUpperCase()}`;
    // one $15-off coupon per customer code — promotion codes are shareable by design
    const H = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded' };
    const coupon = await fetch('https://api.stripe.com/v1/coupons', {
      method: 'POST', headers: H,
      body: new URLSearchParams({ amount_off: '1500', currency: 'usd', duration: 'once', name: `Referral — ${code}` }),
      signal: AbortSignal.timeout(15000),
    }).then(r => r.json()).catch(() => null);
    if (!coupon?.id) return bad(res, 502, 'could not create coupon');
    const promo = await fetch('https://api.stripe.com/v1/promotion_codes', {
      method: 'POST', headers: H,
      body: new URLSearchParams({ 'promotion[type]': 'coupon', 'promotion[coupon]': coupon.id, code, 'metadata[referrer]': String(o.cust_id) }),
      signal: AbortSignal.timeout(15000),
    }).then(r => r.json()).catch(() => null);
    if (!promo?.id) return bad(res, 502, 'could not create referral code');
    await q(`UPDATE customers SET referral_code=$2 WHERE id=$1`, [o.cust_id, code]);
    res.json({ code, off: '$15', credit: '$15' });
  } catch (e) { bad(res, 500, e.message); }
});

// --- competitor benchmarking: up to 3 rival domains tested against the same
// AI-engine answers we already fetch — zero extra probe cost.
app.post('/api/orders/:publicId/competitors', async (req, res) => {
  try {
    const o = await one(`SELECT o.site_id, o.paid FROM orders o WHERE o.public_id=$1`, [req.params.publicId]);
    if (!o) return bad(res, 404, 'order not found');
    if (!o.paid) return bad(res, 402, 'payment required');
    const list = (req.body?.competitors || [])
      .map(c => String(c).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, ''))
      .filter(c => /^[a-z0-9][a-z0-9.-]+\.[a-z]{2,}$/.test(c))
      .slice(0, 3);
    await q(`UPDATE sites SET competitors=$2 WHERE id=$1`, [o.site_id, JSON.stringify(list)]);
    res.json({ ok: true, competitors: list, note: list.length ? 'benchmarked on the next AI citation check' : 'competitors cleared' });
  } catch (e) { bad(res, 500, e.message); }
});

// --- recover dashboard links: email every order for this address
app.post('/api/orders/recover', async (req, res) => {
  try {
    const { email } = req.body || {};
    if (!email || !OK_EMAIL.test(email)) return bad(res, 400, 'valid email required');
    if (freeLimited(req.ip, 5)) return bad(res, 429, 'daily limit reached');
    const orders = await q(
      `SELECT o.public_id, o.sku, s.url AS site_url, o.created_at
       FROM orders o JOIN customers c ON c.id=o.customer_id JOIN sites s ON s.id=o.site_id
       WHERE c.email=$1 ORDER BY o.created_at DESC LIMIT 10`, [email.trim().toLowerCase()]);
    if (orders.length) sendRecoveryEmail({ email: email.trim().toLowerCase(), orders }).catch(() => {});
    res.json({ ok: true, sent: orders.length }); // same response either way — no enumeration
  } catch (e) { bad(res, 500, e.message); }
});

// --- review-link pack: ready-to-send "review us" links for claimed profiles
// buyer submits missing info (needs_info orders) — no admin key: the order id
// is the secret. Merges into the kit and queues the order when gaps clear.
app.post('/api/orders/:publicId/info', async (req, res) => {
  try { res.json(await submitInfo(req.params.publicId, req.body || {})); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

// --- outreach pack: unlinked-mention reclamation + directory gaps.
// Real deliverable for offpage/full — genuine backlink work, not spam.
app.get('/api/orders/:publicId/outreach', async (req, res) => {
  const data = await orderStatus(req.params.publicId);
  if (!data) return bad(res, 404, 'order not found');
  const pack = await buildOutreachPack({
    siteUrl: data.order.site_url, siteName: data.order.site_name,
    offpage: data.order.audit?.offpage || null,
  });
  res.json(pack);
});

app.get('/api/orders/:publicId/reviewpack', async (req, res) => {
  const data = await orderStatus(req.params.publicId);
  if (!data) return bad(res, 404, 'order not found');
  const domain = new URL(data.order.site_url).hostname;
  const links = reviewLinks(domain, data.order.site_name || domain);
  const tpl = reviewEmailTemplate(data.order.site_name || domain, domain);
  if (req.query.format === 'json') return res.json({ links, emailTemplate: tpl });
  res.type('text/html').send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Review pack — ${domain}</title>
<style>body{font-family:Inter,system-ui;background:#faf8f3;color:#161d19;max-width:640px;margin:40px auto;padding:0 16px}h1{font-family:Georgia,serif;font-weight:500}a{color:#0e4f38;font-weight:600}.card{background:#fffefb;border:1px solid #e8e2d5;border-radius:12px;padding:20px;margin:14px 0}pre{white-space:pre-wrap;background:#faf8f3;border:1px solid #e8e2d5;border-radius:8px;padding:14px;font-size:13px}.muted{color:#67726a;font-size:13px}</style></head><body>
<h1>Review-link pack</h1><p class="muted">Claim each profile once, then share the link with happy customers.</p>
${links.map(l => `<div class="card"><b>${l.platform}</b><div class="muted">${l.note || ''}</div><a href="${l.url}" target="_blank" style="word-break:break-all;font-size:13px">${l.url}</a></div>`).join('')}
<h1>Ready-to-send email</h1><pre>${(tpl || '').replace(/</g, '&lt;')}</pre>
<p class="muted"><a href="/o/${req.params.publicId}">← back to your dashboard</a></p></body></html>`);
});

// --- launch-platform kit: PH / BetaList / Microlaunch playbook built from the kit
app.get('/api/orders/:publicId/launchkit', async (req, res) => {
  const data = await orderStatus(req.params.publicId);
  if (!data) return bad(res, 404, 'order not found');
  const site = await one(`SELECT s.kit FROM sites s JOIN orders o ON o.site_id=s.id WHERE o.public_id=$1`, [req.params.publicId]);
  const kit = launchKit({ name: data.order.site_name, url: data.order.site_url, kit: site?.kit || {} });
  if (req.query.format === 'json') return res.json(kit);
  res.type('text/html').send(packPage({
    title: 'Launch-platform kit', back: `/o/${req.params.publicId}`,
    intro: 'A coordinated launch-day spike — high-authority links + real users in one push. Run it on a Tuesday.',
    body: `
      <h2>Your assets — prep these first</h2>
      <div class="card">${kit.assets.map(a => `<div class="asset"><b>${a.asset}</b><div class="muted">${a.why}</div></div>`).join('')}</div>
      <h2>Platforms — in launch order</h2>
      ${kit.platforms.map(p => `<div class="card"><h3>${p.name}<span class="pill">${p.authority}</span><span class="pill">${p.when}</span></h3>
        <a href="${p.url}" target="_blank" class="muted">${p.url}</a><ol>${p.steps.map(s => `<li>${s}</li>`).join('')}</ol></div>`).join('')}
      <h2>Timeline</h2><div class="card">${kit.timeline.map(t => `<div class="tl"><b>${t.day}</b><span>${t.action}</span></div>`).join('')}</div>
      <h2>Launch-day email draft</h2><pre>Subject: ${esc(kit.emailDraft.subject)}\n\n${esc(kit.emailDraft.body)}</pre>`,
  }));
});

// --- ecosystem profile pack: claimable brand profiles with a backlink each
app.get('/api/orders/:publicId/ecopack', async (req, res) => {
  const data = await orderStatus(req.params.publicId);
  if (!data) return bad(res, 404, 'order not found');
  const site = await one(`SELECT s.kit FROM sites s JOIN orders o ON o.site_id=s.id WHERE o.public_id=$1`, [req.params.publicId]);
  const pack = ecoPack({ name: data.order.site_name, url: data.order.site_url, kit: site?.kit || {} });
  if (req.query.format === 'json') return res.json(pack);
  res.type('text/html').send(packPage({
    title: 'Ecosystem profile pack', back: `/o/${req.params.publicId}`,
    intro: 'Free claimable profiles — each one is a real backlink + a "real company" trust signal. ~2 hours total.',
    body: pack.map(p => `<div class="card"><h3>${p.name}<span class="pill">${p.da}</span><span class="pill">${p.effort}</span></h3>
      <div class="muted">${p.type} · link: ${p.link}</div>
      <a href="${p.url}" target="_blank" class="muted">${p.url}</a>
      ${p.note ? `<div class="muted" style="color:#b45309;margin-top:4px">⚠ ${p.note}</div>` : ''}
      <ol>${p.steps.map(s => `<li>${s}</li>`).join('')}</ol></div>`).join(''),
  }));
});

// --- auth: register / login / logout / me / claim (account takeover by email verify)
app.post('/api/auth/register', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !OK_EMAIL.test(email)) return bad(res, 400, 'valid email required');
    if (!password || password.length < 8) return bad(res, 400, 'password must be 8+ characters');
    if (freeLimited(req.ip, 10)) return bad(res, 429, 'too many attempts — try tomorrow');
    const r = await register({
      email, password,
      sendClaim: token => sendClaimEmail({ email, url: `${BASE()}/account?claim=${token}` }),
    });
    if (r.error) return bad(res, 409, r.error);
    if (r.claimSent) return res.json({ ok: true, claimSent: true });
    res.setHeader('Set-Cookie', sessionCookie(await createSession(r.customerId)));
    res.json({ ok: true });
  } catch (e) { bad(res, 500, e.message); }
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return bad(res, 400, 'email and password required');
  if (freeLimited(req.ip, 10)) return bad(res, 429, 'too many attempts — try tomorrow');
  const token = await login({ email, password });
  if (!token) {
    const exists = await one(`SELECT password_hash FROM customers WHERE email=$1`, [String(email).trim().toLowerCase()]);
    return bad(res, 401, exists && !exists.password_hash
      ? 'no password on this email yet — register to claim your account'
      : 'wrong email or password');
  }
  res.setHeader('Set-Cookie', sessionCookie(token));
  res.json({ ok: true });
});

app.post('/api/auth/forgot', async (req, res) => {
  const { email } = req.body || {};
  if (!email || !OK_EMAIL.test(email)) return bad(res, 400, 'valid email required');
  if (freeLimited(req.ip, 5)) return bad(res, 429, 'too many attempts — try later');
  const token = await createReset(email);
  if (token) sendResetEmail({ email: email.trim().toLowerCase(), url: `${BASE()}/reset?token=${token}` }).catch(() => {});
  res.json({ ok: true }); // same response either way — no account enumeration
});

app.post('/api/auth/reset', async (req, res) => {
  const { token, password } = req.body || {};
  if (!password || password.length < 8) return bad(res, 400, 'password must be 8+ characters');
  const customerId = await consumeReset(token || '', password);
  if (!customerId) return bad(res, 400, 'reset link expired — request a fresh one');
  res.setHeader('Set-Cookie', sessionCookie(await createSession(customerId)));
  res.json({ ok: true });
});

app.post('/api/auth/logout', async (req, res) => {
  await destroySession(req);
  res.setHeader('Set-Cookie', 'rv_session=; HttpOnly; Path=/; Max-Age=0');
  res.json({ ok: true });
});

// in-account password change — verify the current one, then rotate
app.post('/api/auth/password', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  const { current, password } = req.body || {};
  if (!password || password.length < 8) return bad(res, 400, 'new password must be 8+ characters');
  const cust = await one(`SELECT password_hash FROM customers WHERE id=$1`, [c.id]);
  if (cust?.password_hash && !checkPassword(current || '', cust.password_hash))
    return bad(res, 401, 'current password is wrong');
  await q(`UPDATE customers SET password_hash=$2 WHERE id=$1`, [c.id, hashPassword(password)]);
  res.json({ ok: true });
});

app.get('/api/auth/claim', async (req, res) => {
  const customerId = await consumeClaim(req.query.token || '');
  if (!customerId) return res.redirect('/account?error=claim-expired');
  res.setHeader('Set-Cookie', sessionCookie(await createSession(customerId)));
  res.redirect('/account');
});

app.get('/api/auth/me', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return res.json({ customer: null });
  const ent = await one(
    `SELECT
       EXISTS(SELECT 1 FROM orders WHERE customer_id=$1 AND paid AND sku IN ('autopilot','autopilotpro')) AS content,
       EXISTS(SELECT 1 FROM orders WHERE customer_id=$1 AND paid AND sku IN ('siteguard','autopilot','autopilotpro')) AS guard,
       EXISTS(SELECT 1 FROM orders o JOIN sites s ON s.id=o.site_id WHERE o.customer_id=$1 AND o.paid AND (o.monitor_addon OR o.sku='monitor' OR s.monitor_until > now())) AS monitor,
       EXISTS(SELECT 1 FROM orders WHERE customer_id=$1 AND paid AND sku<>'free') AS paid,
       EXISTS(SELECT 1 FROM orders WHERE customer_id=$1 AND paid AND stripe_customer IS NOT NULL) AS stripe,
       EXISTS(SELECT 1 FROM content_sites WHERE customer_id=$1) AS has_sites,
       (SELECT is_agency FROM customers WHERE id=$1) AS agency`, [c.id]);
  res.json({
    customer: { id: c.id, email: c.email, name: c.name || null, phone: c.phone || null, since: c.created_at || null },
    entitlements: ent || {},
    orders: await customerOrders(c.id),
    reports: await customerReports(c.email),
  });
});

// profile details — name/phone collected at checkout, editable in-account
app.post('/api/auth/profile', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  const { name, phone } = req.body || {};
  await q(`UPDATE customers SET name=$2, phone=$3 WHERE id=$1`,
    [c.id, String(name || '').trim().slice(0, 120) || null, String(phone || '').trim().slice(0, 40) || null]);
  res.json({ ok: true });
});

// self-serve billing: Stripe portal session for any paid order the customer owns
app.post('/api/billing/portal', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  const o = await one(
    `SELECT stripe_customer FROM orders WHERE public_id=$1 AND customer_id=$2 AND stripe_customer IS NOT NULL`,
    [String(req.body?.publicId || ''), c.id]);
  if (!o) return bad(res, 404, 'no billing account on that order');
  try {
    const Stripe = (await import('stripe')).default;
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    const sess = await stripe.billingPortal.sessions.create({
      customer: o.stripe_customer,
      return_url: `${process.env.PUBLIC_BASE_URL}/account`,
    });
    res.json({ url: sess.url });
  } catch (e) { bad(res, 400, e.message); }
});

// --- lead capture: every free-check click stores email+url before the audit runs
app.post('/api/leads', async (req, res) => {
  try {
    const { email, url } = req.body || {};
    if (!email || !url) return bad(res, 400, 'email and url required');
    if (!OK_EMAIL.test(email)) return bad(res, 400, 'that email doesn\'t look right');
    const lid = crypto.randomBytes(8).toString('base64url');
    await q(`INSERT INTO leads (email, url, public_id) VALUES ($1,$2,$3)`, [email.trim().toLowerCase(), url, lid]);
    res.json({ ok: true, lid });
  } catch (e) { bad(res, 500, e.message); }
});
app.post('/api/leads/score', async (req, res) => {
  try {
    const { email, url, lid, score, auth, audit } = req.body || {};
    await q(`UPDATE leads SET score=$1, auth_score=$2, audit=$3::jsonb WHERE public_id=$4`,
      [score ?? null, auth ?? null, audit ? JSON.stringify(audit) : null, lid || '']);
    // email the report link — the lead gets value even if they never buy
    const l = await one(`SELECT public_id FROM leads WHERE public_id=$1`, [lid || '']);
    if (l && score !== undefined) sendReportEmail({
      email, url, lid, score, grade: audit?.grade || '—', auth,
      issues: audit?.checks ? audit.checks.filter(c => c.status !== 'pass').length : 0,
      summary: audit?.summary || null,
    }).catch(() => {});
    res.json({ ok: true });
  } catch (e) { bad(res, 500, e.message); }
});

// --- persistent public report page: GET /r/:lid renders stored audit
app.get('/api/report/:lid', async (req, res) => {
  const row = await one(`SELECT url, audit, score, auth_score, created_at FROM leads WHERE public_id=$1`, [req.params.lid]);
  if (!row?.audit) return bad(res, 404, 'report not found');
  // free report = homepage-level only: scores + check statuses. The deep
  // payload (element evidence, per-page rows, fix text) is the paid PDF.
  const a = { ...row.audit };
  delete a.issues; delete a.pages; delete a.fixPlan;
  if (a.checks) a.checks = a.checks.map(c => { const { fix, ...rest } = c; return rest; });
  res.json({ url: row.url, audit: a, createdAt: row.created_at });
});
app.get('/r/:lid', (req, res) => res.sendFile(path.join(ROOT, 'web', 'report.html')));

// --- content engine: customer autopilot sites
import { planKeywords, runDueArticles, writeArticle, publishWordPress, publishWebhook } from './contentengine.mjs';

// platform fingerprinting — probe a domain and guess its CMS so connect flows
// can preselect the right access lane. `access` = how Devin reaches the site:
// api (CMS REST), git (repo), ftp (file access), hosted (no write API).
async function detectPlatform(domain) {
  const r = await fetch(`https://${domain}/`, {
    redirect: 'follow', signal: AbortSignal.timeout(12000),
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; RankViper/1.0; +https://rankviper.com)' },
  });
  const html = (await r.text()).slice(0, 400000);
  const low = html.toLowerCase();
  const powered = `${r.headers.get('x-powered-by') || ''} ${r.headers.get('server') || ''} ${r.headers.get('x-generator') || ''}`.toLowerCase();
  // order matters — check CMS fingerprints before generic builder/PHP signals
  const tests = [
    // ── native CMS APIs ──
    [/wp-content|wp-includes|\/wp-json|name=["']generator["'][^>]*wordpress/i, 'wordpress', 'api', 'WordPress detected — connect with an application password'],
    [/cdn\.shopify|myshopify\.com|shopify\.theme|x-shopid/i.test(low) || /shopify/i.test(powered), 'shopify', 'api', 'Shopify detected — connect with an Admin API token'],
    [/\/media\/jui\/|com_content|name=["']generator["'][^>]*joomla/i, 'joomla', 'api', 'Joomla detected — connect with an API token'],
    [/ghost\.io|\/ghost\/api|content\/ghost/i.test(low) || /ghost/i.test(powered), 'ghost', 'api', 'Ghost detected — connect with an Admin API key'],
    // ── PHP CMSs / e-commerce — file access via FTP/SFTP ──
    [/name=["']generator["'][^>]*drupal|drupalsettings|drupal\.settings|\/sites\/default\/files/i.test(low) || /drupal/i.test(powered), 'drupal', 'ftp', 'Drupal detected — connect via FTP/SFTP for file-level access'],
    [/data-mage-init|magento_|\/static\/frontend\/|varien\//i.test(low) || /magento/i.test(powered), 'magento', 'ftp', 'Magento detected — connect via FTP/SFTP for file-level access'],
    [/prestashop|content\/modules\/|\/themes\/default-bootstrap/i, 'prestashop', 'ftp', 'PrestaShop detected — connect via FTP/SFTP'],
    [/route=common|catalog\/view\/theme|index\.php\?route/i, 'opencart', 'ftp', 'OpenCart detected — connect via FTP/SFTP'],
    [/typo3|typo3conf/i.test(low) || /typo3/i.test(powered), 'typo3', 'ftp', 'TYPO3 detected — connect via FTP/SFTP'],
    [/modx|assets\/components/i.test(low) && /modx/i.test(low), 'modx', 'ftp', 'MODX detected — connect via FTP/SFTP'],
    [/textpattern/i.test(low), 'textpattern', 'ftp', 'Textpattern detected — connect via FTP/SFTP'],
    // ── code frameworks → repo access ──
    [/__next\/|__next_data__|data-nextjs/i.test(low) || /vercel|next\.js/i.test(powered), 'nextjs', 'git', 'Next.js detected — connect its git repo — RankViper edits the code directly'],
    [/__nuxt|_nuxt\//i.test(low), 'nuxt', 'git', 'Nuxt/Vue site — connect its git repo'],
    [/gatsby|__gatsby/i.test(low), 'gatsby', 'git', 'Gatsby detected — connect its git repo'],
    [/data-astro|astro\.build/i.test(low), 'astro', 'git', 'Astro detected — connect its git repo'],
    [/generator["'][^>]*hugo/i.test(low), 'hugo', 'git', 'Hugo site — connect its git repo'],
    [/jekyll/i.test(low) && /generator/i.test(low), 'jekyll', 'git', 'Jekyll site — connect its git repo'],
    // ── hosted builders — no write access, be honest ──
    [/wix\.com|x-wix-|wixstatic|_wix_browser_sess/i.test(low) || /wix/i.test(powered), 'wix', 'hosted', 'Wix detected — no write API; connect an admin login for guided fixes or use webhook'],
    [/squarespace|sqsp|static1\.squarespace/i.test(low) || /squarespace/i.test(powered), 'squarespace', 'hosted', 'Squarespace detected — no write API; guided fixes or webhook'],
    [/webflow\.io|data-wf-|webflow\.js|webflow\.com/i.test(low), 'webflow', 'hosted', 'Webflow detected — webhook (Zapier/Make) or manual'],
    [/weebly\.com|wsite-/i.test(low), 'weebly', 'hosted', 'Weebly detected — guided fixes or webhook'],
    [/framer\.com|framerusercontent|framer\.site/i.test(low), 'framer', 'hosted', 'Framer detected — webhook or manual'],
    [/godaddysites|godaddy\.com\/websites/i.test(low) || /duda/i.test(low), 'builder', 'hosted', 'Hosted builder detected — guided fixes or webhook'],
    [/bigcommerce|cdn\d*\.bigcommerce/i.test(low), 'bigcommerce', 'hosted', 'BigCommerce detected — webhook or manual'],
    [/hubspot|hs-sites|hs-scripts/i.test(low), 'hubspot', 'hosted', 'HubSpot CMS detected — webhook or manual'],
    [/blogger\.com|blogspot/i.test(low), 'blogger', 'hosted', 'Blogger detected — guided fixes or manual'],
    [/jimdo/i.test(low), 'jimdo', 'hosted', 'Jimdo detected — guided fixes or manual'],
    [/carrd\.co|carrd/i.test(low), 'carrd', 'hosted', 'Carrd detected — manual (single-page builder)'],
    // ── generic PHP / static — FTP is the universal lane ──
    [/php/i.test(powered), 'php-custom', 'ftp', 'Custom PHP site — connect via FTP/SFTP — RankViper edits files directly'],
  ];
  for (const [t, plat, access, hint] of tests) {
    const hit = typeof t === 'boolean' ? t : t.test(low) || t.test(powered);
    if (hit) return { domain, platform: plat, access, hint, confident: true };
  }
  // no fingerprint → probably hand-built static HTML; FTP is still the lane
  if (html.length > 200) return { domain, platform: 'static-html', access: 'ftp', hint: 'No CMS detected — looks like a static/custom site; FTP/SFTP gives RankViper file access', confident: false };
  return { domain, platform: 'unknown', access: null, hint: 'Couldn\'t identify the platform — pick manually', confident: false };
}

app.get('/api/content/detect-platform', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  const raw = String(req.query.domain || '').trim();
  if (!raw) return bad(res, 400, 'domain required');
  const domain = raw.replace(/^https?:\/\//i, '').replace(/^www\./, '').replace(/\/.*$/, '');
  try { res.json(await detectPlatform(domain)); }
  catch (e) { res.json({ domain, platform: 'unknown', hint: `Couldn't reach the site (${e.message.slice(0, 60)}) — pick manually`, confident: false }); }
});

// order-scoped detection — public dashboards have no session; the order id is
// the capability, and we only probe the site's own domain (no SSRF surface)
app.get('/api/orders/:publicId/detect-platform', async (req, res) => {
  const o = await one(`SELECT s.url FROM orders o JOIN sites s ON s.id=o.site_id WHERE o.public_id=$1`, [req.params.publicId]);
  if (!o) return bad(res, 404, 'not found');
  const domain = o.url.replace(/^https?:\/\//i, '').replace(/^www\./, '').replace(/\/.*$/, '');
  try { res.json(await detectPlatform(domain)); }
  catch (e) { res.json({ domain, platform: 'unknown', hint: `Couldn't reach the site — pick manually`, confident: false }); }
});

app.post('/api/content/sites', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  try {
    // gate: content autopilot is a paid product — customer needs a paid
    // content SKU (or an admin override) before connecting sites
    const entitled = await one(
      `SELECT 1 FROM orders WHERE customer_id=$1 AND paid IS TRUE
         AND sku IN ('autopilot','autopilotpro') LIMIT 1`, [c.id]);
    const isAdmin = process.env.ADMIN_KEY && req.headers['x-admin-key'] === process.env.ADMIN_KEY;
    if (!entitled && !isAdmin) {
      return bad(res, 402, 'Content Autopilot is a paid plan — grab it at rankviper.com/#pricing, then connect your site here');
    }
    const { domain, niche, wpUrl, wpUser, wpAppPassword, webhookUrl, autopilot,
            platform = null, shop, accessToken, siteUrl, apiToken, catid,
            repo, token, branch, path, host, port, user, password, webroot, adminKey,
            adminUrl, username, notes, consent } = req.body || {};
    if (!domain) return bad(res, 400, 'domain required');
    // connecting real credentials requires explicit consent (recorded)
    let plat = platform || (wpUrl ? 'wordpress' : webhookUrl ? 'webhook' : 'manual');
    if (plat !== 'manual' && !consent)
      return bad(res, 400, 'consent required — check the authorization box before connecting');
    const kit = req.body.kit ? JSON.stringify(req.body.kit) : null;
    // platform creds are AES-256-GCM encrypted at rest (siteaccess.mjs)
    const { encData, testAccess } = await import('./siteaccess.mjs');
    // verify credentials actually work before claiming "connected"
    const TEST_FIELDS = {
      wordpress: { siteUrl: wpUrl, username: wpUser, appPassword: wpAppPassword },
      shopify: { shop, accessToken },
      joomla: { siteUrl, apiToken },
      github: { repo, token, branch, path },
      ftp: { host, port, user, password, webroot },
      ghost: { siteUrl, adminKey },
      other: { adminUrl },
    };
    let verified = null;
    if (TEST_FIELDS[plat]) {
      const t = await testAccess(plat, TEST_FIELDS[plat]);
      if (!t.ok) return bad(res, 400, t.reason || 'connection failed', { reason: t.reason, fix: t.fix });
      verified = t.detail;
    } else if (plat === 'webhook') {
      const t = await testAccess('other', { adminUrl: webhookUrl });
      if (!t.ok) return bad(res, 400, 'Webhook URL unreachable — ' + (t.reason || ''), { reason: t.reason, fix: t.fix });
      verified = 'webhook reachable';
    }
    let accessEnc = null;
    if (plat === 'shopify') {
      if (!shop || !accessToken) return bad(res, 400, 'Shopify needs the .myshopify.com domain + Admin API access token');
      accessEnc = encData({ shop, accessToken });
    } else if (plat === 'joomla') {
      if (!siteUrl || !apiToken) return bad(res, 400, 'Joomla needs the site URL + API token');
      accessEnc = encData({ siteUrl, apiToken, catid: catid || '2' });
    } else if (plat === 'github') {
      if (!repo || !token) return bad(res, 400, 'GitHub needs owner/repo + a fine-grained token (Contents: write)');
      accessEnc = encData({ repo, token, branch: branch || 'main', path: path || '' });
    } else if (plat === 'ftp') {
      if (!host || !user || !password) return bad(res, 400, 'FTP/SFTP needs host + username + password');
      accessEnc = encData({ host, port: port || '21', user, password, webroot: webroot || '/' });
    } else if (plat === 'ghost') {
      if (!siteUrl || !adminKey) return bad(res, 400, 'Ghost needs the site URL + an Admin API key');
      accessEnc = encData({ siteUrl, adminKey });
    } else if (plat === 'other') {
      if (!adminUrl || !username || !password) return bad(res, 400, 'Admin login needs the panel URL + username + password');
      accessEnc = encData({ adminUrl, username, password, notes: notes || '' });
    }
    const rows = await q(
      `INSERT INTO content_sites(customer_id, domain, niche, kit, wp_url, wp_user, wp_app_password, webhook_url, autopilot, platform, access_enc, consent_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, CASE WHEN $10='manual' THEN NULL ELSE now() END) RETURNING id`,
      [c.id, domain.replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, ''), niche || null, kit, wpUrl || null, wpUser || null, wpAppPassword || null, webhookUrl || null, !!autopilot, plat, accessEnc]);
    // connection successful → start everything: keyword research runs now,
    // due articles flow to the Devin lane on the next sweep
    planKeywords(rows[0].id).catch(e => console.error('[content] auto-research:', e.message));
    res.json({ ok: true, id: rows[0].id, verified: !!verified, detail: verified });
  } catch (e) { bad(res, 400, e.message); }
});

app.get('/api/content/sites', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  const sites = await q(`SELECT id, domain, niche, wp_url, webhook_url, autopilot, status, platform, access_status, created_at,
    (access_enc IS NOT NULL OR wp_url IS NOT NULL OR webhook_url IS NOT NULL OR (platform='static' AND static_dir IS NOT NULL)) AS has_creds
    FROM content_sites WHERE customer_id=$1 ORDER BY created_at DESC`, [c.id]);
  for (const s of sites) {
    s.stats = await one(`SELECT count(*) FILTER (WHERE status='planned') planned, count(*) FILTER (WHERE status='published') published, count(*) FILTER (WHERE status='draft') drafts, count(*) FILTER (WHERE status='failed') failed FROM content_articles WHERE site_id=$1`, [s.id]);
  }
  res.json({ sites });
});

// ——— shared site connection ————————————————————————————————————————
// ONE connect on the account dashboard powers every module: autopilot
// articles (content_sites row) AND on-page fixes (site_access per order).
app.get('/api/account/connection', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  let site = await one(
    `SELECT id, domain, platform, access_status, autopilot, consent_at, created_at
     FROM content_sites WHERE customer_id=$1 AND access_enc IS NOT NULL
     ORDER BY created_at DESC LIMIT 1`, [c.id]);
  // fallback: customer connected on the order dashboard — site_access exists
  // but no content_sites row; surface it so the account card agrees
  if (!site) {
    site = await one(
      `SELECT sa.platform, sa.status AS access_status, sa.consent_at, sa.created_at,
              regexp_replace(s.url, '^https?://(www\\.)?|/.*$', '', 'g') AS domain,
              false AS autopilot, NULL::uuid AS id
       FROM site_access sa JOIN orders o ON o.id=sa.order_id JOIN sites s ON s.id=o.site_id
       WHERE o.customer_id=$1 AND sa.status IN ('connected','stale')
       ORDER BY sa.updated_at DESC LIMIT 1`, [c.id]);
  }
  // count fix-plan orders that also received the fan-out connection
  const linked = site ? await one(
    `SELECT count(*)::int AS n FROM site_access sa JOIN orders o ON o.id=sa.order_id
     WHERE o.customer_id=$1 AND sa.status='connected'`, [c.id]) : { n: 0 };
  res.json({ connection: site ? { ...site, ordersLinked: linked.n } : null });
});

app.post('/api/account/connect', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  try {
    const { domain, platform, consent } = req.body || {};
    const f = req.body?.fields || req.body || {};
    if (!domain) return bad(res, 400, 'domain required');
    const dom = domain.replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '');
    const plat = platform || 'other';
    if (!consent) return bad(res, 400, 'consent required — authorize access before connecting');
    // verify credentials against the real platform before saving —
    // same field-name mapping the order/content connect lanes use
    const { encData, testAccess, saveAccess, ACCESS_FIELDS } = await import('./siteaccess.mjs');
    const TEST_FIELDS = {
      wordpress: { siteUrl: f.wpUrl || f.siteUrl, username: f.wpUser || f.username, appPassword: f.wpAppPassword || f.appPassword },
      shopify: { shop: f.shop, accessToken: f.accessToken },
      joomla: { siteUrl: f.siteUrl, apiToken: f.apiToken },
      github: { repo: f.repo, token: f.token, branch: f.branch, path: f.path },
      ftp: { host: f.host, port: f.port, user: f.user, password: f.password, webroot: f.webroot },
      ghost: { siteUrl: f.siteUrl, adminKey: f.adminKey },
      other: { adminUrl: f.adminUrl, username: f.username, password: f.password, notes: f.notes },
    };
    const test = plat === 'webhook'
      ? await testAccess('other', { adminUrl: f.webhookUrl })
      : await testAccess(plat, TEST_FIELDS[plat] || f);
    if (!test.ok) return bad(res, 400, test.reason || 'connection failed', { reason: test.reason, fix: test.fix });
    const accessEnc = plat === 'manual' ? null : encData(TEST_FIELDS[plat] || f);
    // legacy columns some publishers still read: wp_* for the WP direct
    // lane, webhook_url for the webhook lane, niche for article targeting
    const tf = TEST_FIELDS[plat] || {};
    const wpCols = plat === 'wordpress' ? { u: tf.siteUrl, n: tf.username, p: tf.appPassword } : { u: null, n: null, p: null };
    const hookUrl = plat === 'webhook' ? f.webhookUrl : null;
    const nicheIn = f.niche || req.body.niche || null;
    // autopilot only runs for customers who actually bought it — a
    // submissions-only customer still gets the shared connection (on-page
    // fixes) but no free article pipeline
    const contentEntitled = await one(
      `SELECT 1 FROM orders WHERE customer_id=$1 AND paid IS TRUE
         AND sku IN ('autopilot','autopilotpro') LIMIT 1`, [c.id]);
    const autoOn = !!contentEntitled;
    // 1) autopilot lane — upsert the content_sites row for this domain
    const existing = await one(`SELECT id FROM content_sites WHERE customer_id=$1 AND domain=$2`, [c.id, dom]);
    const site = existing
      ? await one(`UPDATE content_sites SET platform=$2, access_enc=$3,
                    autopilot = CASE WHEN consent_at IS NULL AND $9 THEN true ELSE autopilot END,
                    consent_at=now(), access_status='connected', status='active',
                    wp_url=COALESCE($4,wp_url), wp_user=COALESCE($5,wp_user), wp_app_password=COALESCE($6,wp_app_password),
                    webhook_url=COALESCE($7,webhook_url), niche=COALESCE($8,niche)
                    WHERE id=$1 RETURNING id`, [existing.id, plat, accessEnc, wpCols.u, wpCols.n, wpCols.p, hookUrl, nicheIn, autoOn])
      : await one(`INSERT INTO content_sites(customer_id, domain, platform, access_enc, autopilot, review_mode, consent_at, access_status, wp_url, wp_user, wp_app_password, webhook_url, niche)
                    VALUES ($1,$2,$3,$4,$5,'publish',now(),'connected',$6,$7,$8,$9,$10) RETURNING id`,
                    [c.id, dom, plat, accessEnc, autoOn, wpCols.u, wpCols.n, wpCols.p, hookUrl, nicheIn]);
    // connection successful → start everything: keyword research runs only
    // for entitled customers (unpaid connect still stores the site row)
    if (autoOn) planKeywords(site.id).catch(e => console.error('[content] auto-research:', e.message));
    // 2) on-page lane — fan the same creds out to every paid fix-plan
    // order on this domain so "one connection" covers all cards
    const fixOrders = await q(
      `SELECT o.id, o.public_id, s.url FROM orders o JOIN sites s ON s.id=o.site_id
       WHERE o.customer_id=$1 AND o.paid AND o.sku IN ('auditfix','full','bundle','ecomonpage','ecombundle')`, [c.id]);
    let ordersLinked = 0;
    for (const o of fixOrders) {
      const odom = (o.url || '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '');
      if (odom !== dom || !ACCESS_FIELDS[plat]) continue;
      await saveAccess(o.id, plat, TEST_FIELDS[plat] || f, true).catch(() => {});
      ordersLinked++;
      import('./sitefixer.mjs').then(m => m.applyAutoFixes(o.public_id)).catch(() => {});
    }
    res.json({ ok: true, verified: true, detail: test.detail, domain: dom, platform: plat, ordersLinked });
  } catch (e) { bad(res, 400, e.message); }
});

// one disconnect clears every lane — content creds + order creds
app.post('/api/account/disconnect', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  const { domain } = req.body || {};
  await q(
    `UPDATE content_sites SET platform='manual', access_enc=NULL, wp_url=NULL, wp_user=NULL,
     wp_app_password=NULL, webhook_url=NULL, autopilot=false, consent_at=NULL, access_status='connected'
     WHERE customer_id=$1 AND domain=$2`, [c.id, domain]);
  const { revokeAccess } = await import('./siteaccess.mjs');
  const ords = await q(
    `SELECT o.id, s.url FROM orders o JOIN sites s ON s.id=o.site_id WHERE o.customer_id=$1`, [c.id]);
  for (const o of ords) {
    const odom = (o.url || '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '');
    if (odom === domain) await revokeAccess(o.id).catch(() => {});
  }
  res.json({ ok: true });
});

// one-shot summary that powers the dashboard's product cards
app.get('/api/account/cards', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  const paid = await q(
    `SELECT o.id, o.public_id, o.sku, o.status, o.monitor_addon, s.url, s.audit,
            (s.monitor_until > now()) AS monitor_until_active FROM orders o JOIN sites s ON s.id=o.site_id
     WHERE o.customer_id=$1 AND o.paid ORDER BY o.created_at DESC`, [c.id]);
  const progress = async (o) => {
    const t = await one(
      `SELECT count(*) FILTER (WHERE status IN ('done','live'))::int done, count(*)::int total
       FROM submissions WHERE order_id=$1 AND visible`, [o.id]);
    return t.total ? t : null;
  };
  const citeProgress = async (o) => {
    const t = await one(
      `SELECT count(*) FILTER (WHERE status='done')::int done, count(*)::int total
       FROM concierge_tasks WHERE order_id=$1`, [o.id]);
    return t.total ? t : null;
  };
  const cards = { submissions: [], citations: [], onpage: [], content: null, monitor: null, siteguard: null };
  for (const o of paid) {
    const card = { pid: o.public_id, sku: o.sku, url: o.url, status: o.status };
    if (['starter', 'growth', 'volume', 'full', 'bundle', 'pro', 'ecombundle'].includes(o.sku)) {
      card.progress = await progress(o);
      cards.submissions.push(card);
    }
    if (['offpage', 'autopilotpro', 'bundle', 'pro', 'ecombundle', 'guestposts'].includes(o.sku)) {
      card.progress = await citeProgress(o);
      cards.citations.push(card);
    }
    if (['auditfix', 'full', 'bundle', 'ecomonpage', 'ecombundle'].includes(o.sku)) {
      const fx = await one(
        `SELECT count(*) FILTER (WHERE status='applied')::int done, count(*)::int total
         FROM fix_runs WHERE order_id=$1`, [o.id]);
      const jobs = await one(
        `SELECT count(*) FILTER (WHERE status IN ('queued','running'))::int open, count(*)::int total
         FROM fix_jobs WHERE order_id=$1`, [o.id]);
      const plan = { n: Array.isArray(o.audit?.fixPlan) ? o.audit.fixPlan.length : 0 };
      if (fx.total || jobs.total || plan.n) cards.onpage.push({ ...card, fixes: fx, openJobs: jobs.open, planned: plan.n });
    }
    // monitoring is folded into plans — the card shows live/dropped counts
    // for the customer's monitored site (monitor_until set by the plan)
    if (!cards.monitor && (o.sku === 'monitor' || o.monitor_addon || o.monitor_until_active)) {
      cards.monitor = await one(
        `SELECT count(*) FILTER (WHERE status='live')::int live_count,
                count(*) FILTER (WHERE status='dropped')::int gone_count,
                max(last_checked) AS checked_at
         FROM submissions WHERE order_id=$1 AND visible`, [o.id]) || { status: 'scheduled' };
      cards.monitor.url = o.url;
      cards.monitor.pid = o.public_id;
    }
    // site health: guard data exists for every connected content site — the
    // weekly sweep covers them all. Surface it for guard-entitled plans.
    if (o.sku === 'siteguard' || o.sku === 'autopilot' || o.sku === 'autopilotpro') {
      const dom = (o.url || '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '');
      cards.siteguard = await one(
        `SELECT sc.score, sc.run_at AS checked_at, sc.pages_checked FROM siteguard_checks sc
         JOIN content_sites cs ON cs.id=sc.site_id
         WHERE cs.domain=$1 ORDER BY sc.run_at DESC LIMIT 1`, [dom]) || { status: 'scheduled' };
      cards.siteguard.url = o.url;
    }
    if (o.sku === 'autopilot') cards.content = { pid: o.public_id, url: o.url };
  }
  res.json(cards);
});

// disconnect a site — creds deleted everywhere (content + order lanes),
// autopilot off, article history kept
app.post('/api/content/sites/:id/disconnect', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  const site = await one('SELECT domain FROM content_sites WHERE id=$1 AND customer_id=$2', [req.params.id, c.id]);
  const r = await q(
    `UPDATE content_sites SET platform='manual', access_enc=NULL, wp_url=NULL, wp_user=NULL,
     wp_app_password=NULL, webhook_url=NULL, autopilot=false, consent_at=NULL
     WHERE id=$1 AND customer_id=$2`, [req.params.id, c.id]);
  // same domain could be fanned out to order-level access — clear it too
  if (site?.domain) {
    const { revokeAccess } = await import('./siteaccess.mjs');
    const ords = await q(
      `SELECT o.id, s.url FROM orders o JOIN sites s ON s.id=o.site_id WHERE o.customer_id=$1`, [c.id]);
    for (const o of ords) {
      const odom = (o.url || '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '');
      if (odom === site.domain) await revokeAccess(o.id).catch(() => {});
    }
  }
  res.json({ ok: r.rowCount > 0 });
});

app.get('/api/content/sites/:id', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  const site = await one('SELECT id, customer_id, domain, niche, wp_url, webhook_url, autopilot, review_mode, status FROM content_sites WHERE id=$1', [req.params.id]);
  if (!site || site.customer_id !== c.id) return bad(res, 404, 'not found');
  const articles = await q('SELECT id, keyword, title, status, wp_post_id, scheduled_for, published_at, refreshed_at, error, meta FROM content_articles WHERE site_id=$1 ORDER BY scheduled_for NULLS LAST, created_at', [site.id]);
  const vis = await q('SELECT score, grade, created_at FROM visibility_checks WHERE site_id=$1 ORDER BY created_at DESC LIMIT 12', [site.id]);
  const { guardHistory } = await import('./siteguard.mjs');
  const guard = await guardHistory(site.id).catch(() => []);
  res.json({ site, articles, visibility: vis, guard });
});

// guard + refresh manual triggers
app.post('/api/content/sites/:id/guard', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  try {
    const site = await one('SELECT id, customer_id FROM content_sites WHERE id=$1', [req.params.id]);
    if (!site || site.customer_id !== c.id) return bad(res, 404, 'not found');
    const { guardSite } = await import('./siteguard.mjs');
    res.json(await guardSite(site.id));
  } catch (e) { bad(res, 500, e.message); }
});

app.post('/api/content/articles/:id/refresh', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  try {
    const a = await one(
      `SELECT a.*, s.customer_id, s.domain, s.niche, s.kit, s.wp_url, s.wp_user, s.wp_app_password, s.webhook_url
         FROM content_articles a JOIN content_sites s ON s.id=a.site_id WHERE a.id=$1`, [req.params.id]);
    if (!a || a.customer_id !== c.id) return bad(res, 404, 'not found');
    const { refreshArticle } = await import('./refresh.mjs');
    res.json(await refreshArticle(a));
  } catch (e) { bad(res, 500, e.message); }
});

// llms.txt + entity schema package for a customer site
app.get('/api/content/sites/:id/files', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  try {
    const site = await one('SELECT id, customer_id FROM content_sites WHERE id=$1', [req.params.id]);
    if (!site || site.customer_id !== c.id) return bad(res, 404, 'not found');
    const { siteFiles } = await import('./contentengine.mjs');
    res.json(await siteFiles(site.id));
  } catch (e) { bad(res, 500, e.message); }
});

// ── site access: customer pastes credentials after payment so fixes/publishing
// happen done-for-you. AES-256-GCM encrypted at rest; ops decrypts only.
import { saveAccess, accessStatus, opsAccess, ACCESS_FIELDS } from './siteaccess.mjs';
app.get('/api/orders/:publicId/access', async (req, res) => {
  const order = await one('SELECT id FROM orders WHERE public_id=$1', [req.params.publicId]);
  if (!order) return bad(res, 404, 'not found');
  res.json({ ...(await accessStatus(order.id)), fields: Object.keys(ACCESS_FIELDS) });
});
app.post('/api/orders/:publicId/access', async (req, res) => {
  try {
    const order = await one('SELECT id, sku, paid FROM orders WHERE public_id=$1', [req.params.publicId]);
    if (!order) return bad(res, 404, 'not found');
    const { platform, fields, consent } = req.body || {};
    if (!consent) return bad(res, 400, 'consent required — you must authorize site access before connecting');
    // actually verify the credentials work before claiming "connected"
    const { testAccess } = await import('./siteaccess.mjs');
    const test = await testAccess(platform, fields || {});
    if (!test.ok) return bad(res, 400, test.reason || 'connection failed', { reason: test.reason, fix: test.fix });
    await saveAccess(order.id, platform, fields || {}, true);
    // paid fix-plan orders: fire the auto-fixer in the background — the
    // dashboard's fix plan fills in as items apply and verify
    if (order.paid && ['auditfix','full','bundle','ecomonpage','ecombundle'].includes(order.sku))
      import('./sitefixer.mjs').then(m => m.applyAutoFixes(req.params.publicId))
        .catch(e => console.error('[fix] auto-apply:', e.message));
    res.json({ ok: true, verified: true, detail: test.detail });
  } catch (e) { bad(res, 400, e.message); }
});
// ——— live support chat ————————————————————————————————————————————
// thread 'o:<publicId>' = order dashboard (public like the dash itself);
// thread 'c:<customerId>' = account page — session must match the id
async function chatThreadFor(req) {
  const t = String(req.query.thread || req.body?.thread || '');
  if (t.startsWith('o:')) {
    const pid = t.slice(2);
    if (!/^[a-z0-9]{6,10}$/i.test(pid)) return null;
    return (await one('SELECT id FROM orders WHERE public_id=$1', [pid])) ? t : null;
  }
  if (t.startsWith('c:')) {
    const c = await sessionCustomer(req);
    return c && t === 'c:' + c.id ? t : null;
  }
  return null;
}
app.get('/api/chat/messages', async (req, res) => {
  const t = await chatThreadFor(req);
  if (!t) return bad(res, 403, 'invalid thread');
  const msgs = await q(`SELECT id, sender, body, created_at FROM chat_messages WHERE thread=$1 ORDER BY id LIMIT 200`, [t]);
  res.json({ messages: msgs });
});
app.post('/api/chat/messages', async (req, res) => {
  const t = await chatThreadFor(req);
  if (!t) return bad(res, 403, 'invalid thread');
  const body = String(req.body?.body || '').trim().slice(0, 2000);
  if (!body) return bad(res, 400, 'empty message');
  await q(`INSERT INTO chat_messages(thread, sender, body) VALUES ($1,'customer',$2)`, [t, body]);
  res.json({ ok: true });
});
// ops console — list threads w/ unread customer counts, read + reply
app.get('/api/ops/chat', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const threads = await q(
    `SELECT thread, max(created_at) AS last_at,
            count(*) FILTER (WHERE sender='customer' AND read_at IS NULL)::int AS unread,
            (SELECT body FROM chat_messages m2 WHERE m2.thread=m.thread ORDER BY id DESC LIMIT 1) AS last_msg,
            (SELECT sender FROM chat_messages m3 WHERE m3.thread=m.thread ORDER BY id DESC LIMIT 1) AS last_sender
     FROM chat_messages m GROUP BY thread ORDER BY last_at DESC LIMIT 100`);
  res.json({ threads });
});
app.get('/api/ops/chat/:thread', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const msgs = await q(`SELECT id, sender, body, created_at FROM chat_messages WHERE thread=$1 ORDER BY id LIMIT 500`, [req.params.thread]);
  await q(`UPDATE chat_messages SET read_at=now() WHERE thread=$1 AND sender='customer' AND read_at IS NULL`, [req.params.thread]);
  res.json({ messages: msgs });
});
app.post('/api/ops/chat/:thread', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const body = String(req.body?.body || '').trim().slice(0, 2000);
  if (!body) return bad(res, 400, 'empty message');
  await q(`INSERT INTO chat_messages(thread, sender, body) VALUES ($1,'ops',$2)`, [req.params.thread, body]);
  res.json({ ok: true });
});
app.get('/api/ops/chat/:thread/info', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const t = req.params.thread;
  if (t.startsWith('o:')) {
    const o = await one(`SELECT public_id, email, url, sku, paid FROM orders WHERE public_id=$1`, [t.slice(2)]);
    return res.json({ info: o });
  }
  if (t.startsWith('c:')) {
    const c = await one(`SELECT email, created_at FROM customers WHERE id=$1`, [t.slice(2)]);
    return res.json({ info: c });
  }
  res.json({ info: null });
});

// disconnect — deletes the stored credentials entirely
app.delete('/api/orders/:publicId/access', async (req, res) => {
  const order = await one('SELECT id FROM orders WHERE public_id=$1', [req.params.publicId]);
  if (!order) return bad(res, 404, 'not found');
  const { revokeAccess } = await import('./siteaccess.mjs');
  await revokeAccess(order.id);
  res.json({ ok: true });
});
// ops: everything needed to fulfill the order — creds + fix plan + kit
app.get('/api/ops/access/:publicId', async (req, res) => {
  if (!((process.env.OPS_KEY && req.headers['x-ops-key'] === process.env.OPS_KEY)
     || (process.env.ADMIN_KEY && req.headers['x-admin-key'] === process.env.ADMIN_KEY)))
    return bad(res, 403, 'ops key required');
  const order = await one(
    `SELECT o.id, o.public_id, o.sku, o.status, s.url, s.kit, s.audit, c.email
       FROM orders o JOIN sites s ON s.id=o.site_id JOIN customers c ON c.id=o.customer_id
      WHERE o.public_id=$1`, [req.params.publicId]);
  if (!order) return bad(res, 404, 'not found');
  const access = await opsAccess(order.id);
  res.json({ order: { ...order, audit: order.audit?.fixPlan || null }, access });
});

// ── site fixer: apply fix-plan items via stored access, then re-verify ──
app.post('/api/ops/fix/apply/:publicId', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  try {
    const { applyAutoFixes } = await import('./sitefixer.mjs');
    res.json(await applyAutoFixes(req.params.publicId));
  } catch (e) { bad(res, 400, e.message); }
});
app.post('/api/ops/fix/verify/:publicId', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  try {
    const { verifyFixes } = await import('./sitefixer.mjs');
    res.json(await verifyFixes(req.params.publicId));
  } catch (e) { bad(res, 400, e.message); }
});
// fix runner (tools/fixrunner.mjs) polls for agent jobs, reports back
app.get('/api/ops/fix/job', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const { ensureFixSchema } = await import('./sitefixer.mjs');
  await ensureFixSchema();
  const job = await one(
    `UPDATE fix_jobs SET status='claimed', claimed_at=now()
      WHERE id=(SELECT id FROM fix_jobs WHERE status='queued' ORDER BY id LIMIT 1)
      RETURNING id, prompt, label, kind, ref_id`);
  res.json(job ? { job } : { job: null });
});
app.post('/api/ops/fix/job/:id/done', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const { ok, result, payload } = req.body || {};
  const job = await one('SELECT * FROM fix_jobs WHERE id=$1', [req.params.id]);
  if (!job) return bad(res, 404, 'job not found');
  await q(`UPDATE fix_jobs SET status=$2, result=$3, done_at=now() WHERE id=$1`,
    [job.id, ok ? 'done' : 'failed', String(result || '').slice(0, 2000)]);
  // broken credentials → mark the connection stale + email the customer
  if (!ok && job.order_id) {
    const { looksLikeAuthFailure, flagStaleAccess } = await import('./siteaccess.mjs');
    if (looksLikeAuthFailure(result)) flagStaleAccess(job.order_id, String(result).slice(0, 200)).catch(() => {});
  }
  // article jobs: the payload is the article.json the agent wrote
  if (job.kind === 'article' && job.ref_id) {
    try {
      if (!ok || !payload) throw new Error(String(result || 'no article payload').slice(0, 200));
      const { applyAgentArticle } = await import('./contentengine.mjs');
      const out = await applyAgentArticle(job.ref_id, payload);
      await q(`UPDATE fix_jobs SET result=$2 WHERE id=$1`, [job.id, `article ${out.status}${out.link ? ' → ' + out.link : ''}`]);
    } catch (e) {
      const { failAgentArticle } = await import('./contentengine.mjs');
      await failAgentArticle(job.ref_id, e.message).catch(() => {});
      await q(`UPDATE fix_jobs SET status='failed', result=$2 WHERE id=$1`, [job.id, 'article apply failed: ' + e.message.slice(0, 300)]);
    }
    return res.json({ ok: true });
  }
  // unique copy (kind='variants'): variants.json {"<dir>":{…}} → fill
  // submissions.variant so the worker never calls the LLM for copy
  if (job.kind === 'variants' && job.ref_id) {
    const publicId = job.ref_id.replace(/^var-/, '');
    if (ok && payload) {
      try {
        const map = JSON.parse(payload);
        let n = 0;
        for (const [dirName, v] of Object.entries(map || {})) {
          if (!v?.short && !v?.medium) continue;
          const r = await q(
            `UPDATE submissions SET variant=$3 WHERE dir_name=$2
               AND order_id=(SELECT id FROM orders WHERE public_id=$1) AND variant IS NULL
             RETURNING dir_name`,
            [publicId, dirName, JSON.stringify(v)]);
          n += r.length || 0;
        }
        await q(`UPDATE fix_jobs SET result=$2 WHERE id=$1`, [job.id, `${n} variants stored`]);
      } catch (e) {
        await q(`UPDATE fix_jobs SET status='failed', result=$2 WHERE id=$1`, [job.id, 'variants apply: ' + e.message.slice(0, 200)]);
      }
    }
    return res.json({ ok: true });
  }
  // keyword research (kind='keywords'): keywords.json → plan the calendar
  if (job.kind === 'keywords' && job.ref_id) {
    const siteId = job.ref_id.replace(/^kw-/, '');
    if (ok && payload) {
      try {
        const p = JSON.parse(payload);
        const { applyKeywords } = await import('./contentengine.mjs');
        const added = await applyKeywords(siteId, p.keywords || p);
        await q(`UPDATE fix_jobs SET result=$2 WHERE id=$1`, [job.id, `${added} keywords planned`]);
      } catch (e) {
        await q(`UPDATE fix_jobs SET status='failed', result=$2 WHERE id=$1`, [job.id, 'keywords apply: ' + e.message.slice(0, 200)]);
      }
    }
    return res.json({ ok: true });
  }
  // guest-post writing (kind='gp-article'): article.json → publish + mark task
  if (job.kind === 'gp-article' && job.ref_id) {
    const [publicId, task] = job.ref_id.replace(/^gp-/, '').split('|');
    if (ok && payload) {
      try {
        const art = JSON.parse(payload);
        if (!art.html || !art.title) throw new Error('article.json missing title/html');
        const orderRow = await one(
          `SELECT o.id, o.public_id, s.kit, s.url, $2 AS task FROM orders o JOIN sites s ON s.id=o.site_id WHERE o.public_id=$1`,
          [publicId, task]);
        if (!orderRow) throw new Error('order not found');
        const { publishGpArticle } = await import('./guestpost.mjs');
        const out = await publishGpArticle(orderRow, art);
        await q(`UPDATE fix_jobs SET result=$2 WHERE id=$1`, [job.id, `published via ${out.lane} → ${out.url}`]);
      } catch (e) {
        await q(`UPDATE fix_jobs SET status='failed', result=$2 WHERE id=$1`, [job.id, 'gp publish: ' + e.message.slice(0, 200)]);
        // back to todo so the task isn't stuck — manual/next sweep picks it up
        const { updateTask } = await import('./concierge.mjs');
        await updateTask(publicId, task, { status: 'todo', notes: 'agent write failed — back to queue' }).catch(() => {});
      }
    } else if (!ok) {
      const { updateTask } = await import('./concierge.mjs');
      await updateTask(publicId, task, { status: 'todo', notes: 'agent write failed — back to queue' }).catch(() => {});
    }
    return res.json({ ok: true });
  }
  // self-serve manual targets: OUTPUT.json carries {status,live_url,note} —
  // upsert it as a submission; the recheck pass verifies + screenshots it
  if (job.kind === 'manual-sub' && job.ref_id) {
    const [publicId, domain] = job.ref_id.split('|');
    if (ok && payload) {
      try {
        const p = JSON.parse(payload);
        const ALLOWED = ['live', 'link_posted', 'submitted', 'pending_review', 'awaiting-email', 'already-listed', 'needs-manual', 'blocked', 'failed'];
        const st = ALLOWED.includes(p.status) ? p.status : 'submitted';
        const t = manualTargets().find(x => x.domain === domain);
        // same deterministic creds the agent used — lets the confirm pass
        // pick this row up when status is awaiting-email
        const k = await one(`SELECT s.kit FROM orders o JOIN sites s ON s.id=o.site_id WHERE o.public_id=$1`, [publicId]);
        const kit = typeof k?.kit === 'string' ? JSON.parse(k.kit) : (k?.kit || {});
        const { credsFor } = await import('../src/state.mjs');
        const out = await recordSubmission(publicId, {
          domain, name: t?.name || domain, status: st,
          liveUrl: p.live_url || null, note: p.note || result || null,
          variant: { manual: true, agent: 'devin' },
          accountEmail: credsFor(`order-${publicId}`, t?.name || domain, kit).signupEmail,
        });
        await q(`UPDATE fix_jobs SET result=$2 WHERE id=$1`,
          [job.id, out.ok ? `recorded ${st}${p.live_url ? ' → ' + p.live_url : ''}` : String(out.error).slice(0, 200)]);
      } catch (e) {
        await q(`UPDATE fix_jobs SET status='failed', result=$2 WHERE id=$1`, [job.id, 'payload parse: ' + e.message.slice(0, 200)]);
      }
    }
    return res.json({ ok: true });
  }
  // on-page ops jobs: the agent already worked the site — re-audit, diff and
  // publish the before→after report without anyone pressing "done"
  if (job.kind === 'onpage' && job.ref_id) {
    if (ok) {
      const payloadNotes = (() => { try { return JSON.parse(payload || '{}').notes; } catch { return null; } })();
      const out = await finishOnpageRun(job.ref_id, payloadNotes || result);
      await q(`UPDATE fix_jobs SET result=$2 WHERE id=$1`,
        [job.id, out.ok ? `score ${out.before} → ${out.after} (${out.grade}), ${out.improved} improved` : String(out.error).slice(0, 300)]);
    }
    return res.json({ ok: true });
  }
  if (ok && job.order_id) {
    await q(`UPDATE fix_runs SET status='applied', detail=$3, applied_at=now() WHERE order_id=$1 AND step=$2`,
      [job.order_id, job.step, 'agent: ' + String(result || '').slice(0, 300)]);
  }
  res.json({ ok: true });
});
app.get('/api/ops/fix/jobs', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const jobs = await q(`SELECT j.id, j.step, j.label, j.status, j.result, j.created_at, o.public_id
     FROM fix_jobs j JOIN orders o ON o.id=j.order_id ORDER BY j.id DESC LIMIT 50`);
  res.json({ jobs });
});

// agency whitelabel: hides RankViper branding on the customer's /o/ dashboard
// so resellers can forward the link under their own name.
app.post('/api/ops/whitelabel/:publicId', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const on = req.body?.on !== false;
  await q(`UPDATE orders SET whitelabel=$2 WHERE public_id=$1`, [req.params.publicId, on]);
  res.json({ ok: true, whitelabel: on });
});

// ── public proof wall: anonymized recent verified listings. Screenshot +
// directory only — no customer identity, no order ids. ──
app.get('/api/proof-wall', async (_req, res) => {
  try {
    const [rows, stats] = await Promise.all([
      q(
        `SELECT s.dir_name, s.domain, s.status, s.shot_path, s.live_at, s.updated_at, s.dofollow
         FROM submissions s JOIN orders o ON o.id = s.order_id
         WHERE s.status IN ('live','link_posted','email-confirmed') AND s.shot_path IS NOT NULL
         ORDER BY COALESCE(s.live_at, s.updated_at) DESC LIMIT 60`),
      one(`SELECT (SELECT count(*)::int FROM submissions WHERE status IN ('live','link_posted','email-confirmed')) AS verified,
                  (SELECT count(*)::int FROM submissions WHERE shot_path IS NOT NULL) AS screenshots,
                  (SELECT count(*)::int FROM submissions WHERE dofollow) AS dofollow,
                  (SELECT count(DISTINCT order_id)::int FROM submissions WHERE status IN ('live','link_posted','email-confirmed')) AS sites,
                  (SELECT count(*)::int FROM submissions WHERE status IN ('live','link_posted','email-confirmed')
                     AND updated_at > now() - interval '7 days') AS this_week`),
    ]);
    const dirs = loadJSON('directories.json', []);
    const tiers = new Map(dirs.map(d => [d.domain, d.tier]));
    const das = new Map(loadJSON('verified-directories.json', []).map(d => [d.domain, d.da]));
    res.json({ stats, items: rows.map(r => ({
      directory: r.dir_name, domain: r.domain, status: r.status,
      shot: r.shot_path, at: r.live_at || r.updated_at,
      dofollow: !!r.dofollow, tier: tiers.get(r.domain) || null, da: das.get(r.domain) || null,
    })) });
  } catch (e) { bad(res, 500, e.message); }
});

// ── concierge: tier-1 manual fulfillment ──
app.get('/api/orders/:publicId/concierge', async (req, res) => {
  try {
    const { conciergeProgress } = await import('./concierge.mjs');
    res.json({ tasks: await conciergeProgress(req.params.publicId) });
  } catch (e) { bad(res, 500, e.message); }
});

// ops endpoints — OPS_KEY protected, for the human doing tier-1 work.
// the admin key also passes: one operator, one panel, no key juggling.
const opsOk = req =>
  (process.env.OPS_KEY && req.headers['x-ops-key'] === process.env.OPS_KEY) ||
  (process.env.ADMIN_KEY && req.headers['x-admin-key'] === process.env.ADMIN_KEY);
// ── guarantee watch: paid orders approaching/past the 60-day verified
// target — the make-good worklist, not a black box. ──
// set/clear the agency's client email for white-label monthly reports
// ops: point a content_sites row at the static publisher — writes articles as
// HTML files into a mounted dir (self-host dogfooding, ops-managed deploys)
app.post('/api/ops/content-static/:siteId', async (req, res) => {
  if (!opsOk(req)) return bad(res, 401, 'unauthorized');
  const { dir, base } = req.body || {};
  if (!dir) return bad(res, 400, 'dir required');
  const r = await q(`UPDATE content_sites SET platform='static', static_dir=$2, static_base=$3 WHERE id=$1 RETURNING id`,
    [req.params.siteId, String(dir).slice(0, 500), String(base || '/blog/').slice(0, 200)]);
  if (!r.length) return bad(res, 404, 'site not found');
  res.json({ ok: true });
});

app.post('/api/ops/report-to/:publicId', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (email && !OK_EMAIL.test(email)) return bad(res, 400, 'valid email required');
  const r = await q(`UPDATE orders SET report_to=$2 WHERE public_id=$1 RETURNING public_id`, [req.params.publicId, email || null]);
  if (!r.length) return bad(res, 404, 'order not found');
  res.json({ ok: true, report_to: email || null });
});

app.get('/api/ops/guarantee', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const { SKUS } = await import('./plans.mjs');
  const rows = await q(
    `SELECT o.public_id, o.sku, o.status, o.finished_at,
            (SELECT count(*)::int FROM submissions s WHERE s.order_id=o.id AND s.status='live') AS live
     FROM orders o WHERE o.paid AND o.status='done' AND o.finished_at IS NOT NULL
     ORDER BY o.finished_at DESC LIMIT 200`);
  res.json({ items: rows.filter(r => SKUS[r.sku]?.guarantee).map(r => ({
    publicId: r.public_id, sku: r.sku, live: r.live, target: SKUS[r.sku].guarantee,
    daysSinceFinish: Math.floor((Date.now() - new Date(r.finished_at)) / 864e5),
    status: r.live >= SKUS[r.sku].guarantee ? 'met'
      : (Date.now() - new Date(r.finished_at)) > 60 * 864e5 ? 'UNDER TARGET — make good' : 'in window',
  })) });
});

app.get('/api/ops/concierge', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const rows = await q(
    `SELECT o.public_id, o.sku, c.email, count(*) FILTER (WHERE t.status='todo')::int AS todo,
            count(*) FILTER (WHERE t.status='done')::int AS done, count(*)::int AS total
       FROM concierge_tasks t JOIN orders o ON o.id=t.order_id JOIN customers c ON c.id=o.customer_id
      GROUP BY o.public_id, o.sku, c.email HAVING count(*) FILTER (WHERE t.status='done') < count(*)
      ORDER BY o.public_id`);
  res.json({ open: rows });
});
app.get('/api/ops/concierge/:publicId', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  try {
    const { conciergeBrief } = await import('./concierge.mjs');
    res.json(await conciergeBrief(req.params.publicId));
  } catch (e) { bad(res, 404, e.message); }
});
app.post('/api/ops/concierge/:publicId/:task', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  try {
    const { updateTask } = await import('./concierge.mjs');
    res.json(await updateTask(req.params.publicId, req.params.task, {
      status: req.body?.status, notes: req.body?.notes, proofUrl: req.body?.proofUrl }));
  } catch (e) { bad(res, 404, e.message); }
});

// manually trigger the auto-publish lane for one gp_ task (write + publish now)
app.post('/api/ops/guestpost/:publicId/:task', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  try {
    const { publishGpTask, ensureGpSchema } = await import('./guestpost.mjs');
    await ensureGpSchema();
    const row = await one(
      `SELECT t.task, o.id, o.public_id, o.kit, s.url
         FROM concierge_tasks t JOIN orders o ON o.id=t.order_id JOIN sites s ON s.id=o.site_id
        WHERE o.public_id=$1 AND t.task=$2`, [req.params.publicId, req.params.task]);
    if (!row) return bad(res, 404, 'task not found');
    res.json(await publishGpTask(row));
  } catch (e) { bad(res, 500, e.message); }
});

// ── admin-gated on-page optimization ──────────────────────────────────────
// Ops starts a run (snapshots a fresh "before" audit + stores instructions
// for the fixer/Devin), then marks it done (re-audits → "after" report).
// The customer dashboard shows progress and the finished before/after report.
// after-audit + diff + publish — shared by the manual /done button and the
// fixrunner reporting an onpage job back (kind='onpage')
async function finishOnpageRun(publicId, notes) {
  const site = await one(
    `SELECT s.id, s.url, s.onpage FROM sites s JOIN orders o ON o.site_id=s.id
      WHERE o.public_id=$1`, [publicId]);
  if (!site?.onpage || site.onpage.status !== 'running')
    return { error: 'no on-page run in progress — press start first', code: 400 };
  const { auditSite } = await import('./onpage.mjs');
  const after = await auditSite(site.url).catch(e => ({ error: e.message }));
  if (after.error) return { error: `after-audit failed: ${after.error}`, code: 502 };
  const beforeChecks = new Map((site.onpage.before?.checks || []).map(c => [c.label, c]));
  const improved = [], regressed = [];
  for (const c of after.checks || []) {
    const b = beforeChecks.get(c.label);
    if (!b) continue;
    const rank = { fail: 0, warn: 1, pass: 2 };
    if (rank[c.status] > rank[b.status]) improved.push({ label: c.label, group: c.group, from: b.status, to: c.status });
    else if (rank[c.status] < rank[b.status]) regressed.push({ label: c.label, group: c.group, from: b.status, to: c.status });
  }
  const onpage = {
    ...site.onpage,
    status: 'done',
    done_at: new Date().toISOString(),
    notes: String(notes || '').slice(0, 1000),
    after: { score: after.score, grade: after.grade, summary: after.summary, checks: (after.checks || []).map(c => ({ label: c.label, group: c.group, status: c.status, detail: c.detail })) },
    improved, regressed,
  };
  await q(`UPDATE sites SET onpage=$2::jsonb, audit=$3::jsonb WHERE id=$1`,
    [site.id, JSON.stringify(onpage), JSON.stringify(after)]);
  await q(`INSERT INTO alerts (order_id, level, message) VALUES
    ((SELECT id FROM orders WHERE site_id=$1 LIMIT 1),'info',$2)`, [site.id,
    `On-page optimization complete — score ${site.onpage.before?.score ?? '?'} → ${after.score} (${after.grade}).`]).catch(() => {});
  // tell the customer — once per order (order_emails PK dedups)
  const cust = await one(`SELECT o.id, c.email FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.public_id=$1`, [publicId]).catch(() => null);
  if (cust) {
    const ins = await q(`INSERT INTO order_emails (order_id, kind) VALUES ($1,'onpage-done') ON CONFLICT DO NOTHING RETURNING order_id`, [cust.id]).catch(() => []);
    if (ins.length) {
      const { sendOnpageDoneEmail } = await import('./mail.mjs');
      sendOnpageDoneEmail({ email: cust.email, publicId, before: site.onpage.before?.score, after: after.score, improved: improved.length }).catch(() => {});
    }
  }
  return { ok: true, before: site.onpage.before?.score, after: after.score, grade: after.grade, improved: improved.length, regressed: regressed.length };
}

// devin-lane prompt for an on-page ops run — same credential format as
// sitefixer.agentPrompt so the fixrunner can work any connected platform
function onpageJobPrompt(site, access, instructions) {
  const checks = site.onpage?.before?.checks || [];
  const fails = checks.filter(c => c.status === 'fail').map(c => `- ${c.label} (${c.group})${c.detail ? ': ' + String(c.detail).slice(0, 120) : ''}`).join('\n') || '- none';
  const warns = checks.filter(c => c.status === 'warn').map(c => `- ${c.label} (${c.group})`).join('\n') || '- none';
  const credLines = access?.fields
    ? Object.entries(access.fields).map(([k, v]) => `${k}: ${v}`).join('\n')
    : '';
  const gitSpec = access?.platform === 'github' && access.fields?.repo
    ? `GIT: clone=https://x-access-token:${access.fields.token}@github.com/${access.fields.repo}.git branch=${access.fields.branch || 'main'}\nREPO PATH: ${access.fields.path || '/'}\n`
    : '';
  return `You are running an on-page SEO optimization pass on a live customer website.

SITE: ${site.url}
PLATFORM: ${access?.platform || 'unknown'}
${gitSpec}${credLines ? `ACCESS:\n${credLines}\n` : ''}
OPERATOR INSTRUCTIONS (highest priority — follow these exactly):
${instructions || 'No special instructions — fix what the audit below flags.'}

BEFORE-AUDIT — score ${site.onpage?.before?.score ?? '?'}/100 (${site.onpage?.before?.grade || '?'}):
FAILING CHECKS:
${fails}
WARNINGS:
${warns}

Rules:
- If the repository is already cloned in your working directory, find the page/component rendering ${site.url}; otherwise use the ACCESS credentials to reach the site.
- Back up every file before editing (file.ext.rankviper-backup). Smallest safe diffs only — do not redesign.
- Never delete content. Never change pricing/contact info. Never touch checkout or forms.
- After each change, fetch the live page and confirm the fix is present in the served HTML.
- If you have no access credentials above, do NOT attempt edits — instead write a prioritized fix plan.
- When finished, write OUTPUT.json in this directory: {"notes": "one-paragraph summary of what you changed and where"}`;
}

const onpageStart = async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const site = await one(
    `SELECT s.id, s.url, s.onpage, o.id AS order_id FROM sites s JOIN orders o ON o.site_id=s.id
      WHERE o.public_id=$1`, [req.params.publicId]);
  if (!site) return bad(res, 404, 'order not found');
  const { auditSite } = await import('./onpage.mjs');
  const before = await auditSite(site.url).catch(e => ({ error: e.message }));
  if (before.error) return bad(res, 502, `before-audit failed: ${before.error}`);
  const onpage = {
    status: 'running',
    instructions: String(req.body?.instructions || '').slice(0, 2000),
    started_at: new Date().toISOString(),
    before: { score: before.score, grade: before.grade, summary: before.summary, checks: (before.checks || []).map(c => ({ label: c.label, group: c.group, status: c.status, detail: c.detail })) },
  };
  await q(`UPDATE sites SET onpage=$2::jsonb WHERE id=$1`, [site.id, JSON.stringify(onpage)]);
  // hand the run to the devin lane — the fixrunner picks it up within ~30s,
  // works the site, and its done-report re-audits + publishes automatically
  site.onpage = onpage;
  const { ensureFixSchema } = await import('./sitefixer.mjs');
  const { opsAccess } = await import('./siteaccess.mjs');
  await ensureFixSchema();
  const access = await opsAccess(site.order_id).catch(() => null);
  await q(`UPDATE fix_jobs SET status='superseded', done_at=now()
           WHERE order_id=$1 AND kind='onpage' AND status IN ('queued','claimed')`, [site.order_id]);
  await q(`INSERT INTO fix_jobs (order_id, step, label, prompt, kind, ref_id) VALUES ($1,NULL,$2,$3,'onpage',$4)`,
    [site.order_id, `on-page pass — ${site.url}`, onpageJobPrompt(site, access, onpage.instructions), req.params.publicId]);
  res.json({ ok: true, score: before.score, grade: before.grade, queued: true });
};
app.post('/api/ops/onpage/:publicId/start', onpageStart);

app.post('/api/ops/onpage/:publicId/done', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const out = await finishOnpageRun(req.params.publicId, req.body?.notes);
  if (out.error) return bad(res, out.code, out.error);
  res.json(out);
});

// push every showable submission at once — the common case is "push everything
// verified", not clicking 100 rows one by one
app.post('/api/admin/order/:publicId/push-all', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const r = await q(
    `UPDATE submissions s SET visible=true FROM orders o
      WHERE s.order_id=o.id AND o.public_id=$1 AND NOT s.visible
        AND s.status IN ('live','link_posted','pending_review','submitted','email-confirmed','already-listed')
      RETURNING s.id`, [req.params.publicId]);
  // first push of verified listings → tell the customer once
  if (r.length) {
    const cust = await one(`SELECT o.id, c.email FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.public_id=$1`, [req.params.publicId]).catch(() => null);
    if (cust) {
      const ins = await q(`INSERT INTO order_emails (order_id, kind) VALUES ($1,'listings-pushed') ON CONFLICT DO NOTHING RETURNING order_id`, [cust.id]).catch(() => []);
      if (ins.length) {
        const { sendListingsLiveEmail } = await import('./mail.mjs');
        sendListingsLiveEmail({ email: cust.email, publicId: req.params.publicId, count: r.length }).catch(() => {});
      }
    }
  }
  res.json({ pushed: r.length });
});

// ── customer management: full picture of one customer for the admin panel ──
app.get('/api/admin/customer/:email', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const c = await one(`SELECT id, email, name, phone, is_agency, referral_code, created_at FROM customers WHERE email=$1`,
    [String(req.params.email).trim().toLowerCase()]);
  if (!c) return bad(res, 404, 'no customer with that email');
  const [orders, csites, conn] = await Promise.all([
    customerOrders(c.id),
    q(`SELECT id, domain, platform, status, autopilot, ops_gate,
              (SELECT count(*) FROM content_articles a WHERE a.site_id=cs.id AND a.status='published')::int AS published
       FROM content_sites cs WHERE cs.customer_id=$1`, [c.id]).catch(() => []),
    one(`SELECT domain, platform, access_status FROM content_sites WHERE customer_id=$1 AND access_enc IS NOT NULL ORDER BY created_at DESC LIMIT 1`, [c.id]).catch(() => null),
  ]);
  res.json({ customer: c, orders, csites, connection: conn });
});

// send a password-reset link to any customer — support flow when they can't log in
app.post('/api/admin/customer/reset', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const email = String(req.body?.email || '').trim().toLowerCase();
  const token = await createReset(email);
  if (!token) return bad(res, 404, 'no customer with that email');
  const { sendResetEmail } = await import('./mail.mjs');
  const sent = await sendResetEmail({ email, url: `${BASE()}/reset?token=${token}` });
  res.json({ ok: true, sent });
});

// ── customer quotes: real review replies stored by ops, shown on the site ──
const getQuotes = async () => {
  try { return JSON.parse((await one(`SELECT value FROM settings WHERE key='site_quotes'`))?.value || '[]'); }
  catch { return []; }
};
app.get('/api/quotes', async (_req, res) => res.json({ quotes: await getQuotes() }));
app.post('/api/ops/quote', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const { quote, name, biz } = req.body || {};
  if (!quote || !name) return bad(res, 400, 'quote + name required');
  const quotes = await getQuotes();
  quotes.unshift({ quote: String(quote).slice(0, 400), name: String(name).slice(0, 60), biz: String(biz || '').slice(0, 80), at: new Date().toISOString() });
  await q(`INSERT INTO settings (key, value) VALUES ('site_quotes', $1)
     ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [JSON.stringify(quotes.slice(0, 20))]);
  res.json({ ok: true, total: quotes.length });
});
app.post('/api/ops/quote/delete', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const quotes = await getQuotes();
  const kept = quotes.filter((_, i) => i !== +req.body?.idx);
  await q(`INSERT INTO settings (key, value) VALUES ('site_quotes', $1)
     ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [JSON.stringify(kept)]);
  res.json({ ok: true, total: kept.length });
});

// regenerate /directories/ after catalog edits — one click instead of shell access
app.post('/api/ops/regen-directories', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const { spawn } = await import('child_process');
  const child = spawn(process.execPath, ['scripts/gen-directories.mjs'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', d => out += d);
  child.stderr.on('data', d => out += d);
  child.on('exit', code => res.json({ ok: code === 0, out: out.slice(-2000) }));
});

// single pending-work counter for the admin top bar badge
app.get('/api/ops/pending', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const push = await one(
    `SELECT count(DISTINCT s.order_id)::int AS n FROM submissions s
       WHERE NOT s.visible AND s.status IN ('live','link_posted','pending_review','submitted','email-confirmed','already-listed')`).catch(() => ({}));
  const onp = await one(`SELECT count(*)::int AS n FROM sites WHERE onpage->>'status'='running'`).catch(() => ({}));
  const ap = await one(
    `SELECT count(*)::int AS n FROM content_sites cs JOIN customers c ON c.id=cs.customer_id
       JOIN orders o ON o.customer_id=c.id AND o.paid AND o.sku IN ('autopilot','autopilotpro')
      WHERE cs.autopilot AND NOT cs.ops_gate AND cs.status='active'`).catch(() => ({}));
  const dj = await one(`SELECT count(*)::int AS n FROM fix_jobs WHERE status='queued'`).catch(() => ({}));
  res.json({ push: push?.n || 0, onpage: onp?.n || 0, autopilot: ap?.n || 0, devin: dj?.n || 0 });
});

// pending on-page runs — Devin reads this to know which sites need fixes
app.get('/api/ops/onpage-queue', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const rows = await q(
    `SELECT s.id AS site_id, s.url, s.onpage, o.public_id, c.email
       FROM sites s JOIN orders o ON o.site_id=s.id JOIN customers c ON c.id=o.customer_id
      WHERE s.onpage->>'status' = 'running' ORDER BY (s.onpage->>'started_at')`);
  res.json({ jobs: rows.map(r => ({ publicId: r.public_id, url: r.url, email: r.email, instructions: r.onpage.instructions, started_at: r.onpage.started_at, before: r.onpage.before })) });
});

// ── admin-gated content autopilot ─────────────────────────────────────────
// Articles only generate after ops presses start — with an optional brief
// that flows into the writer/agent prompts for every article on the site.
app.post('/api/ops/autopilot/:siteId/start', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const brief = String(req.body?.brief || '').slice(0, 2000);
  const site = await one(
    `UPDATE content_sites SET ops_gate=true, ops_brief=$2 WHERE id=$1 RETURNING id, domain, status`, [req.params.siteId, brief || null]);
  if (!site) return bad(res, 404, 'site not found');
  // nothing planned yet → kick keyword research so the calendar fills
  const planned = await one(`SELECT count(*)::int AS n FROM content_articles WHERE site_id=$1 AND status='planned'`, [site.id]);
  if (!planned?.n) {
    const { planKeywords } = await import('./contentengine.mjs');
    planKeywords(site.id).catch(e => console.error('[ops] autopilot plan:', e.message));
  }
  res.json({ ok: true, domain: site.domain, status: site.status });
});
app.post('/api/ops/autopilot/:siteId/pause', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const site = await one(`UPDATE content_sites SET ops_gate=false WHERE id=$1 RETURNING domain`, [req.params.siteId]);
  res.json(site ? { ok: true, domain: site.domain } : bad(res, 404, 'site not found'));
});

// ops writes one article right now — keyword from the body, or the next
// planned one on the calendar. Publishes/drafts per the site's settings.
app.post('/api/ops/autopilot/:siteId/write', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  try {
    const site = await one('SELECT * FROM content_sites WHERE id=$1', [req.params.siteId]);
    if (!site) return bad(res, 404, 'site not found');
    let keyword = String(req.body?.keyword || '').trim();
    if (!keyword) {
      const next = await one(`SELECT keyword FROM content_articles WHERE site_id=$1 AND status='planned' ORDER BY id LIMIT 1`, [site.id]);
      keyword = next?.keyword;
    }
    if (!keyword) return bad(res, 400, 'keyword required — none given and the calendar has no planned articles (start autopilot to plan some)');
    const rows = await q(`INSERT INTO content_articles(site_id, keyword, status) VALUES ($1,$2,'writing') ON CONFLICT (site_id, keyword) DO UPDATE SET status='writing' RETURNING *`, [site.id, keyword]);
    const article = rows[0];
    const written = await writeArticle(site, article);
    const pub = site.wp_url ? await publishWordPress(site, article, written) : await publishWebhook(site, article, written);
    const isLive = pub.status === 'publish';
    await q(`UPDATE content_articles SET status=$1, title=$2, slug=$3, body_html=$4, meta=$5, schema_json=$6, wp_post_id=$7, published_at=now() WHERE id=$8`,
      [isLive ? 'published' : 'draft', written.title, written.slug, written.html, JSON.stringify({ metaDescription: written.metaDescription, answerFirst: written.answerFirst, citations: written.researchCitations }), JSON.stringify(written.schemaJson), pub.postId, article.id]);
    res.json({ ok: true, status: isLive ? 'published' : 'draft', link: pub.link, title: written.title });
  } catch (e) { bad(res, 400, e.message); }
});

// ops marks the content-autopilot stage done for an order — alert on the
// dashboard + one-time customer email (order_emails PK dedups)
app.post('/api/ops/content/:publicId/done', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const order = await one(
    `SELECT o.id, o.public_id, c.email FROM orders o JOIN customers c ON c.id=o.customer_id
      WHERE o.public_id=$1`, [req.params.publicId]);
  if (!order) return bad(res, 404, 'order not found');
  const arts = await q(
    `SELECT a.title, a.keyword FROM content_articles a JOIN content_sites cs ON cs.id=a.site_id
       JOIN orders o ON o.customer_id=cs.customer_id
      WHERE o.id=$1 AND a.status='published' ORDER BY a.published_at DESC LIMIT 5`, [order.id]).catch(() => []);
  await q(`INSERT INTO alerts (order_id, level, message) VALUES ($1,'info',$2)`, [order.id,
    arts.length ? `Content autopilot — ${arts.length} article${arts.length === 1 ? '' : 's'} published to your site.`
                : 'Content autopilot — your content work is complete.']).catch(() => {});
  const ins = await q(`INSERT INTO order_emails (order_id, kind) VALUES ($1,'content-done') ON CONFLICT DO NOTHING RETURNING order_id`, [order.id]).catch(() => []);
  let emailed = false;
  if (ins.length) {
    const { sendContentDoneEmail } = await import('./mail.mjs');
    emailed = await sendContentDoneEmail({
      email: order.email, publicId: order.public_id,
      published: arts.length, titles: arts.map(a => a.title || a.keyword),
    }).catch(() => false);
  }
  res.json({ ok: true, published: arts.length, emailed });
});

// content-pilot entitlement — article work (research/write/autopilot) only
// runs for customers with a paid content SKU; a shared-connection site row
// alone doesn't unlock it
async function contentEntitled(c) {
  return !!(await one(
    `SELECT 1 FROM orders WHERE customer_id=$1 AND paid IS TRUE
       AND sku IN ('autopilot','autopilotpro') LIMIT 1`, [c.id]));
}
app.post('/api/content/sites/:id/research', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  try {
    if (!(await contentEntitled(c))) return bad(res, 402, 'Content Autopilot is a paid plan — upgrade at rankviper.com/#pricing');
    const site = await one('SELECT id, customer_id FROM content_sites WHERE id=$1', [req.params.id]);
    if (!site || site.customer_id !== c.id) return bad(res, 404, 'not found');
    res.json(await planKeywords(site.id));
  } catch (e) { bad(res, 400, e.message); }
});

// write one article right now (test/manual) — publishes or drafts per review_mode
app.post('/api/content/sites/:id/write', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  try {
    if (!(await contentEntitled(c))) return bad(res, 402, 'Content Autopilot is a paid plan — upgrade at rankviper.com/#pricing');
    const site = await one('SELECT * FROM content_sites WHERE id=$1', [req.params.id]);
    if (!site || site.customer_id !== c.id) return bad(res, 404, 'not found');
    const { keyword } = req.body || {};
    if (!keyword) return bad(res, 400, 'keyword required');
    const rows = await q(`INSERT INTO content_articles(site_id, keyword, status) VALUES ($1,$2,'writing') ON CONFLICT (site_id, keyword) DO UPDATE SET status='writing' RETURNING *`, [site.id, keyword]);
    const article = rows[0];
    const written = await writeArticle(site, article);
    const pub = site.wp_url ? await publishWordPress(site, article, written) : await publishWebhook(site, article, written);
    const isLive = pub.status === 'publish';
    await q(`UPDATE content_articles SET status=$1, title=$2, slug=$3, body_html=$4, meta=$5, schema_json=$6, wp_post_id=$7, published_at=now() WHERE id=$8`,
      [isLive ? 'published' : 'draft', written.title, written.slug, written.html, JSON.stringify({ metaDescription: written.metaDescription, answerFirst: written.answerFirst, citations: written.researchCitations }), JSON.stringify(written.schemaJson), pub.postId, article.id]);
    res.json({ ok: true, status: isLive ? 'published' : 'draft', link: pub.link, title: written.title });
  } catch (e) { bad(res, 400, e.message); }
});

app.post('/api/content/sites/:id/autopilot', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  const { on, reviewMode } = req.body || {};
  if (on && !(await contentEntitled(c))) return bad(res, 402, 'Content Autopilot is a paid plan — upgrade at rankviper.com/#pricing');
  await q('UPDATE content_sites SET autopilot=$1, review_mode=COALESCE($2, review_mode) WHERE id=$3 AND customer_id=$4', [!!on, reviewMode || null, req.params.id, c.id]);
  res.json({ ok: true });
});

// article body for review
app.get('/api/content/articles/:id', async (req, res) => {
  const c = await sessionCustomer(req);
  if (!c) return bad(res, 401, 'sign in first');
  const a = await one(`SELECT a.* FROM content_articles a JOIN content_sites s ON s.id=a.site_id WHERE a.id=$1 AND s.customer_id=$2`, [req.params.id, c.id]);
  if (!a) return bad(res, 404, 'not found');
  res.json({ article: a });
});

// --- embeddable score badge: <img src="/badge/:lid.svg">
app.get('/badge/:lid.svg', async (req, res) => {
  const row = await one(`SELECT score, audit FROM leads WHERE public_id=$1`, [req.params.lid]);
  if (!row) return bad(res, 404, 'not found');
  const score = row.audit?.score ?? row.score ?? '–';
  const grade = row.audit?.grade || '';
  const col = score >= 85 ? '#1d7a55' : score >= 50 ? '#d97706' : '#dc2626';
  res.type('image/svg+xml').send(`<svg xmlns="http://www.w3.org/2000/svg" width="220" height="34" font-family="Inter,Arial">
    <rect width="220" height="34" rx="17" fill="#faf8f3" stroke="#e8e2d5"/>
    <path d="M17 7 L24 12 L17 27 L10 12 Z" fill="#0e4f38"/>
    <text x="32" y="21" font-size="11" fill="#3a463f">RankViper SEO score</text>
    <text x="150" y="22" font-size="14" font-weight="700" fill="${col}">${score}/100 ${grade}</text>
  </svg>`);
});

// --- admin (protect with ADMIN_KEY)
app.get('/api/admin/stats', async (req, res) => {
  if ((req.headers['x-admin-key'] || req.query.key) !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  const [totals] = await q(
    `SELECT (SELECT count(*) FROM customers)::int AS customers,
            (SELECT count(*) FROM orders)::int AS orders,
            (SELECT count(*) FROM submissions)::int AS submissions,
            (SELECT count(*) FROM submissions WHERE status='live')::int AS live,
            (SELECT count(*) FROM submissions s JOIN orders o ON o.id=s.order_id
              WHERE s.status IN ('queued','scheduled') AND o.status IN ('queued','running','scheduled'))::int AS pending,
            (SELECT count(*) FROM submissions WHERE status IN ('failed','blocked','dropped','paid-wall','no-form','error-shown','no-submit-found','unclear'))::int AS failed,
            (SELECT count(*) FROM orders WHERE status IN ('queued','running','scheduled'))::int AS running,
            (SELECT coalesce(sum(amount_cents),0) FROM orders WHERE paid)::int AS revenue_cents`);
  const customers = await q(
    `SELECT c.email, c.name, c.phone, c.created_at AS since, c.password_hash IS NOT NULL AS has_account,
            count(DISTINCT o.id)::int AS orders,
            array_agg(DISTINCT o.public_id) FILTER (WHERE o.public_id IS NOT NULL) AS order_ids,
            coalesce(sum(o.amount_cents) FILTER (WHERE o.paid),0)::int AS revenue_cents,
            count(st.*) FILTER (WHERE st.status IN ('submitted','awaiting-email','email-confirmed','link_posted','pending_review','live'))::int AS submitted,
            count(st.*) FILTER (WHERE st.status IN ('queued','scheduled'))::int AS pending,
            count(st.*) FILTER (WHERE st.status='live')::int AS live,
            count(st.*) FILTER (WHERE st.status IN ('failed','blocked','dropped','paid-wall','no-form','error-shown','no-submit-found','unclear','needs-manual'))::int AS failed
     FROM customers c
     LEFT JOIN orders o ON o.customer_id=c.id
     LEFT JOIN submissions st ON st.order_id=o.id
     GROUP BY c.id ORDER BY revenue_cents DESC, c.created_at DESC LIMIT 200`);
  res.json({ totals, customers });
});

app.get('/api/admin/orders', async (req, res) => {
  if ((req.headers['x-admin-key'] || req.query.key) !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  const orders = await q(
    `SELECT o.public_id, o.sku, o.status, o.paid, o.amount_cents, o.billing_interval, o.directories_count, o.created_at, c.email, c.name, c.phone, s.url AS site_url,
            (SELECT count(*) FILTER (WHERE st.status IN ('submitted','awaiting-email')) FROM submissions st WHERE st.order_id=o.id) AS ok_count
     FROM orders o JOIN customers c ON c.id=o.customer_id JOIN sites s ON s.id=o.site_id
     ORDER BY o.created_at DESC LIMIT 100`);
  res.json({ orders });
});

// manually mark paid (admin / dev)
app.post('/api/admin/mark-paid/:publicId', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  const ok = await markPaid(req.params.publicId);
  if (ok) provisionAndWelcome(req.params.publicId).catch(() => {});
  res.json({ ok });
});

// ── per-submission manual control: the operator completes listings by hand
// on gated platforms and records the outcome here — proof URL (screenshot or
// live listing link) shows up on the customer's dashboard like any other proof.
app.post('/api/admin/submission/:id/update', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  const { status, note, proofUrl, liveUrl } = req.body || {};
  const ALLOWED = ['live', 'submitted', 'pending_review', 'link_posted', 'needs-manual', 'failed', 'blocked', 'queued'];
  if (!ALLOWED.includes(status)) return bad(res, 400, `status must be one of ${ALLOWED.join(', ')}`);
  const row = await one(
    `UPDATE submissions SET status=$2,
       note = COALESCE($3, note),
       final_url = COALESCE($4, final_url),
       check_url = COALESCE($4, check_url),
       updated_at = now(),
       visible = CASE WHEN COALESCE((SELECT value FROM settings WHERE key='auto_push'),'1') = '1'
                      AND $2 = ANY($5::text[]) THEN true ELSE visible END
     WHERE id=$1 RETURNING id, order_id, dir_name`, [req.params.id, status, note || null, liveUrl || null, SHOWABLE]);
  if (!row) return bad(res, 404, 'submission not found');
  // screenshot proof URL: stash in shot_path if it points at an image/file we host, else keep as link in note
  if (proofUrl) await q(`UPDATE submissions SET shot_path=$2 WHERE id=$1`, [req.params.id, proofUrl]).catch(() => {});
  res.json({ ok: true, dir: row.dir_name });
});

// requeue one submission for the automated agent
app.post('/api/admin/submission/:id/retry', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  const row = await one(
    `UPDATE submissions SET status='queued', run_after=NULL, note=NULL WHERE id=$1 RETURNING order_id`, [req.params.id]);
  if (!row) return bad(res, 404, 'submission not found');
  await q(`UPDATE orders SET status='queued' WHERE id=$1 AND status IN ('done','paused','running')`, [row.order_id]).catch(() => {});
  res.json({ ok: true });
});

// order detail for admin: submissions + concierge tasks + customer info in one
app.get('/api/admin/order/:publicId', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  const order = await one(
    `SELECT o.id, o.public_id, o.sku, o.status, o.paid, o.amount_cents, o.billing_interval, o.checkout_session_id, o.created_at, o.customer_id, c.email, c.name AS customer_name, c.phone AS customer_phone, s.url, s.kit, s.country, s.onpage
       FROM orders o JOIN customers c ON c.id=o.customer_id JOIN sites s ON s.id=o.site_id
      WHERE o.public_id=$1`, [req.params.publicId]);
  if (!order) return bad(res, 404, 'not found');
  const submissions = await q(
    `SELECT id, dir_name, domain, status, note, shot_path, final_url, check_url, updated_at, visible
       FROM submissions WHERE order_id=$1 ORDER BY id`, [order.id]);
  const concierge = await q('SELECT id, task, platform, status, notes, proof_url FROM concierge_tasks WHERE order_id=$1 ORDER BY id', [order.id]).catch(() => []);
  // this customer's content sites on the order's domain — autopilot gate controls
  const dom = (order.url || '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '');
  const csites = await q(
    `SELECT id, domain, status, autopilot, ops_gate, ops_brief, review_mode,
            (SELECT count(*)::int FROM content_articles a WHERE a.site_id=content_sites.id) AS articles,
            (SELECT count(*)::int FROM content_articles a WHERE a.site_id=content_sites.id AND a.status='published') AS published
       FROM content_sites WHERE customer_id=$1 AND domain=$2 ORDER BY created_at`, [order.customer_id, dom]).catch(() => []);
  const kit = typeof order.kit === 'string' ? JSON.parse(order.kit) : (order.kit || {});
  delete order.kit;
  res.json({ order, submissions, concierge, onpage: order.onpage || null, csites, kit: {
    name: kit.name, tagline: kit.tagline, founded: kit.founded, employees: kit.employees,
    contact: kit.contact, descriptions: kit.descriptions, socials: kit.socials, categories: kit.categories || kit.segments,
  }});
});

// ── manual workbench: curated high-DA target list + hand-submission tracking ──
const manualTargets = () => loadJSON('manual-targets.json', []);

// order + kit + every curated target merged with that order's submission rows
app.get('/api/admin/manual/:publicId', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  const order = await one(
    `SELECT o.id, o.public_id, o.sku, o.status, o.paid, o.directories_count, o.customer_id AS cust_id, o.ops_notes, o.pace_per_day, c.email, s.url, s.kit, s.country, s.onpage, s.audit
       FROM orders o JOIN customers c ON c.id=o.customer_id JOIN sites s ON s.id=o.site_id
      WHERE o.public_id=$1`, [req.params.publicId]);
  if (!order) return bad(res, 404, 'order not found');
  // subs + concierge + content-site/article inventory are independent —
  // parallelize (Neon RTT is ~280ms each, sequential reads made the
  // workbench take seconds to open)
  const [subs, concierge, csites, articles, access, pulse] = await Promise.all([
    q(`SELECT id, dir_name, domain, status, note, final_url, check_url, updated_at, variant, visible, run_after
       FROM submissions WHERE order_id=$1`, [order.id]),
    q('SELECT id, task, platform, status, notes, proof_url FROM concierge_tasks WHERE order_id=$1 ORDER BY id', [order.id]).catch(() => []),
    q(`SELECT cs.id, cs.domain, cs.platform, cs.status, cs.autopilot, cs.ops_gate, cs.access_status,
            (SELECT count(*) FROM content_articles a WHERE a.site_id=cs.id AND a.status='published')::int AS published,
            (SELECT count(*) FROM content_articles a WHERE a.site_id=cs.id AND a.status='planned')::int AS planned
       FROM content_sites cs WHERE cs.customer_id=$1 ORDER BY cs.created_at DESC`, [order.cust_id]).catch(() => []),
    q(`SELECT a.id, a.site_id, a.title, a.keyword, a.status, a.published_at
       FROM content_articles a JOIN content_sites cs ON cs.id=a.site_id
      WHERE cs.customer_id=$1 ORDER BY a.id DESC LIMIT 15`, [order.cust_id]).catch(() => []),
    q(`SELECT platform, status, consent_at, updated_at FROM site_access WHERE order_id=$1`, [order.id]).catch(() => []),
    one(`SELECT value FROM settings WHERE key='worker_pulse'`).catch(() => null),
  ]);
  const byDomain = new Map(subs.map(s => [s.domain, s]));
  // plan-scoped workset: the sold count split ~30/30/40 across listings /
  // directories / blog posts, highest DA picked first. Non-primary rows stay
  // available under "more targets" when the top picks don't land enough.
  const BUCKET_OF = { citation:'listings', profile:'listings', directory:'directories', startup:'directories', niche:'directories', guestpost:'blog' };
  const QUOTA = { listings: 0.3, directories: 0.3, blog: 0.4 };
  const plan = order.directories_count || 50;
  const targets = manualTargets().map(t => ({ ...t, sub: byDomain.get(t.domain) || null, bucket: BUCKET_OF[t.type] || 'directories' }));
  for (const [b, frac] of Object.entries(QUOTA)) {
    const picked = targets.filter(t => t.bucket === b).sort((a, z) => z.da - a.da).slice(0, Math.round(plan * frac));
    picked.forEach(t => { t.primary = true; });
  }
  const kit = typeof order.kit === 'string' ? JSON.parse(order.kit) : (order.kit || {});
  delete order.kit;
  const onpage = order.onpage; delete order.onpage;
  // audit → the fix plan the on-page view renders ("what will change");
  // trim to what ops needs — full check list stays on the order row
  const audit = order.audit && typeof order.audit === 'object' ? {
    score: order.audit.score, grade: order.audit.grade,
    checks: (order.audit.checks || []).slice(0, 60),
    fixPlan: order.audit.fixPlan || [],
  } : null;
  delete order.audit;
  res.json({
    order, targets, concierge, onpage, csites, articles, audit, access,
    worker: { pulse: pulse?.value || null },
    kit: {
      name: kit.name, tagline: kit.tagline, founded: kit.founded, employees: kit.employees,
      contact: kit.contact, descriptions: kit.descriptions, socials: kit.socials,
      categories: kit.categories || kit.segments, email: kit.email,
      siteProfile: kit.siteProfile || null,
    },
  });
});

// record a submission outcome on an order — shared by the manual-record
// endpoint and the devin-lane manual-sub job callback
async function recordSubmission(publicId, { domain, name, status, liveUrl, note, proofUrl, checkUrl, variant, accountEmail } = {}) {
  const order = await one(`SELECT id FROM orders WHERE public_id=$1`, [publicId]);
  if (!order) return { error: 'order not found', code: 404 };
  const dirName = (name || domain).slice(0, 200);
  const row = await one(
    `INSERT INTO submissions (order_id, dir_name, domain, status, note, final_url, check_url, shot_path, variant, account_email, live_at, updated_at, visible)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10, CASE WHEN $4='live' THEN now() ELSE NULL END, now(),
               COALESCE((SELECT value FROM settings WHERE key='auto_push'),'1') = '1'
               AND $4 = ANY('{live,link_posted,pending_review,submitted,email-confirmed,already-listed}'::text[]))
       ON CONFLICT (order_id, dir_name) DO UPDATE
         SET status=EXCLUDED.status,
             note=COALESCE(EXCLUDED.note, submissions.note),
             final_url=COALESCE(EXCLUDED.final_url, submissions.final_url),
             check_url=COALESCE(EXCLUDED.check_url, submissions.check_url),
             shot_path=COALESCE(EXCLUDED.shot_path, submissions.shot_path),
             account_email=COALESCE(EXCLUDED.account_email, submissions.account_email),
             variant=EXCLUDED.variant,
             live_at=CASE WHEN EXCLUDED.status='live' THEN COALESCE(submissions.live_at, now()) ELSE submissions.live_at END,
             visible = CASE WHEN COALESCE((SELECT value FROM settings WHERE key='auto_push'),'1') = '1'
                            AND EXCLUDED.status = ANY('{live,link_posted,pending_review,submitted,email-confirmed,already-listed}'::text[])
                            THEN true ELSE submissions.visible END,
             updated_at=now()
       RETURNING id, dir_name, status`,
    [order.id, dirName, domain.toLowerCase().replace(/^www\./, '').slice(0, 200), status,
     note || null, liveUrl || null, checkUrl || liveUrl || null, proofUrl || null, JSON.stringify(variant || { manual: true }),
     accountEmail || null]);
  return { ok: true, sub: row };
}

// record hand-done work: upsert a submissions row on the order (variant.manual=true)
app.post('/api/admin/manual/:publicId/record', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  const { domain, name, status, liveUrl, note, proofUrl, checkUrl } = req.body || {};
  if (!domain || !status) return bad(res, 400, 'domain + status required');
  const ALLOWED = ['live', 'link_posted', 'pending_review', 'submitted', 'needs-manual', 'blocked', 'failed', 'skipped'];
  if (!ALLOWED.includes(status)) return bad(res, 400, `status must be one of ${ALLOWED.join(', ')}`);
  const out = await recordSubmission(req.params.publicId, { domain, name, status, liveUrl, note, proofUrl, checkUrl });
  if (out.error) return bad(res, out.code, out.error);
  res.json(out);
});

// ── self-serve manual targets → devin lane ──────────────────────────────
// Queue the curated self-serve platforms (PRLog, HubPages, Dev.to…) as
// fix_jobs; the fixrunner's devin session does the signup + posting itself.
// OUTPUT.json {status,live_url,note} is upserted as a submission and the
// normal recheck pass verifies + screenshots the live page afterwards.
function manualSubPrompt(order, kit, t, creds) {
  const decode = s => (s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  const c = kit.contact || {};
  const d = kit.descriptions || {};
  const isPost = t.type === 'guestpost' || /post|article|press|blog|publish/i.test(t.note || '');
  const biz = [
    `business name: ${decode(kit.name)}`, `website: ${order.url || ''}`,
    `tagline: ${decode(kit.tagline)}`, `short description: ${decode(d.short).slice(0, 200)}`,
    `long description: ${decode(d.long || d.medium).slice(0, 500)}`,
    `categories: ${(kit.categories || kit.segments || []).join(', ')}`,
    `contact: ${c.firstName || ''} ${c.lastName || ''} · ${c.phoneDisplay || c.phone || ''} · ${c.city || ''}, ${c.countryName || c.country || ''}`,
    `social profiles: ${(kit.socials || []).join(', ')}`,
  ].filter(l => !/:\s*$/.test(l)).join('\n');
  const task = isPost
    ? `TASK — self-publish a post on ${t.name} (${t.submit_url || 'https://' + t.domain}):
- Create a free account if needed, then publish a genuinely useful article (~600-900 words) relevant to the business niche — answer-first opening, practical advice, one natural link to the website. No hard selling.
- Title it like a real blog post, not an ad. After publishing, capture the live post URL.
- ${t.note ? `Platform note: ${t.note}` : ''}`
    : `TASK — get the business listed on ${t.name} (${t.submit_url || 'https://' + t.domain}):
- Find the free submit/add-listing flow, create an account if required, fill every field with the business data, submit.
- Choose FREE options only. If email verification is required, report status "awaiting-email" — a separate pass handles the inbox.
- ${t.note ? `Platform note: ${t.note}` : ''}`;
  return `You are submitting a real customer's business to ${t.name}. Use your browser to do the whole flow yourself — sign up, verify, fill forms, submit.

${biz}

ACCOUNT CREDENTIALS (deterministic — reuse exactly; if the email is taken, SIGN IN with the same email + password):
account email: ${creds.signupEmail}
account password: ${creds.password}
username: ${creds.username}   (if taken: ${creds.usernameAlt})

${task}

HARD RULES:
- Never pay, never enter card details, never pick a paid/premium/featured plan.
- Never invent contact facts (phone, address, names) — if a required field has no data, report status "blocked" and name the missing field.
- Only claim a status the page actually confirms — quote evidence in the note.

When finished, write OUTPUT.json in this directory:
{"status":"live|link_posted|submitted|pending_review|awaiting-email|already-listed|blocked|failed","live_url":"<the public post/listing URL if one exists>","note":"one line — what you did + page evidence"}`;
}

// queue unworked self-serve manual targets for the devin lane
app.post('/api/ops/manual-run/:publicId', async (req, res) => {
  if (!opsOk(req)) return bad(res, 403, 'ops key required');
  const order = await one(
    `SELECT o.id, o.public_id, s.url, s.kit FROM orders o JOIN sites s ON s.id=o.site_id
      WHERE o.public_id=$1`, [req.params.publicId]);
  if (!order) return bad(res, 404, 'order not found');
  const kit = typeof order.kit === 'string' ? JSON.parse(order.kit) : (order.kit || {});
  const worked = new Set(
    (await q(`SELECT domain FROM submissions WHERE order_id=$1 AND status NOT IN ('failed','dead','skipped')`, [order.id])).map(r => r.domain));
  const queued = new Set(
    (await q(`SELECT ref_id FROM fix_jobs WHERE kind='manual-sub' AND status IN ('queued','claimed')`, [])).map(r => r.ref_id));
  const { ensureFixSchema } = await import('./sitefixer.mjs');
  await ensureFixSchema();
  const { credsFor } = await import('../src/state.mjs');
  const limit = Math.min(Math.max(+(req.body?.limit || 5), 1), 20);
  const targets = manualTargets().filter(t => t.self && !worked.has(t.domain) && !queued.has(`${order.public_id}|${t.domain}`));
  let n = 0;
  for (const t of targets.slice(0, limit)) {
    const creds = credsFor(`order-${order.public_id}`, t.name, kit);
    await q(`INSERT INTO fix_jobs (order_id, step, label, prompt, kind, ref_id) VALUES ($1,NULL,$2,$3,'manual-sub',$4)`,
      [order.id, `${t.name} — self-serve`, manualSubPrompt(order, kit, t, creds), `${order.public_id}|${t.domain}`]);
    n++;
  }
  res.json({ ok: true, queued: n, pending: targets.length - n, selfServeTotal: manualTargets().filter(t => t.self).length });
});

// push gate: what reaches the customer dashboard. single toggle + bulk push.
app.post('/api/admin/submission/:id/visible', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  const row = await one(`UPDATE submissions SET visible=$2, updated_at=now() WHERE id=$1 RETURNING id, visible`,
    [req.params.id, !!req.body?.visible]);
  if (!row) return bad(res, 404, 'submission not found');
  res.json({ ok: true, visible: row.visible });
});

app.post('/api/admin/manual/:publicId/push', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  const order = await one(`SELECT id FROM orders WHERE public_id=$1`, [req.params.publicId]);
  if (!order) return bad(res, 404, 'order not found');
  const domains = Array.isArray(req.body?.domains) ? req.body.domains : null;
  const mode = req.body?.mode; // 'verified' = every showable status
  let r;
  if (mode === 'verified') {
    r = await q(
      `UPDATE submissions SET visible=true, updated_at=now()
        WHERE order_id=$1 AND status IN ('live','link_posted','pending_review','submitted','email-confirmed','already-listed')
        RETURNING id`, [order.id]);
  } else if (domains?.length) {
    r = await q(
      `UPDATE submissions SET visible=true, updated_at=now()
        WHERE order_id=$1 AND domain = ANY($2)
        RETURNING id`, [order.id, domains]);
  } else if (mode === 'unpush-all') {
    r = await q(`UPDATE submissions SET visible=false, updated_at=now() WHERE order_id=$1 RETURNING id`, [order.id]);
  } else return bad(res, 400, 'mode=verified|unpush-all or domains[] required');
  // first push of verified listings → tell the customer once
  if (r.length && mode !== 'unpush-all') {
    const cust = await one(`SELECT o.id, c.email FROM orders o JOIN customers c ON c.id=o.customer_id WHERE o.id=$1`, [order.id]).catch(() => null);
    if (cust) {
      const ins = await q(`INSERT INTO order_emails (order_id, kind) VALUES ($1,'listings-pushed') ON CONFLICT DO NOTHING RETURNING order_id`, [cust.id]).catch(() => []);
      if (ins.length) {
        const { sendListingsLiveEmail } = await import('./mail.mjs');
        sendListingsLiveEmail({ email: cust.email, publicId: req.params.publicId, count: r.length }).catch(() => {});
      }
    }
  }
  res.json({ ok: true, pushed: r.length });
});

// ops flags — auto_push: new verified work goes straight to the customer
// dashboard without the manual push click. Kill-switch is one POST.
app.get('/api/admin/settings', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  const row = await one(`SELECT value FROM settings WHERE key='auto_push'`).catch(() => null);
  res.json({ auto_push: row?.value !== '0' }); // default ON — verified work syncs to the customer automatically
});
app.post('/api/admin/settings', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  if ('auto_push' in (req.body || {})) {
    await q(`INSERT INTO settings (key, value) VALUES ('auto_push', $1)
         ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [req.body.auto_push ? '1' : '0']);
  }
  const row = await one(`SELECT value FROM settings WHERE key='auto_push'`).catch(() => null);
  res.json({ ok: true, auto_push: row?.value !== '0' });
});

// save ops workflow notes + pacing on an order — the per-customer work
// log survives across sessions ("day 1: 20 submitted, 3 live, pushed")
app.post('/api/admin/order/:publicId/notes', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  const notes = req.body?.notes != null ? String(req.body.notes).slice(0, 8000) : undefined;
  const pace = req.body?.pace_per_day != null ? Math.max(0, Math.min(200, +req.body.pace_per_day || 0)) : undefined;
  const row = await one(
    `UPDATE orders SET ops_notes=COALESCE($2, ops_notes), pace_per_day=COALESCE($3, pace_per_day)
      WHERE public_id=$1 RETURNING public_id`, [req.params.publicId, notes ?? null, pace ?? null]);
  if (!row) return bad(res, 404, 'order not found');
  res.json({ ok: true });
});

// queue curated targets for the automated agent — the "50-100 automatic" lane
app.post('/api/admin/manual/:publicId/queue', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  const domains = Array.isArray(req.body?.domains) ? req.body.domains : [];
  const order = await one(`SELECT id, pace_per_day FROM orders WHERE public_id=$1`, [req.params.publicId]);
  if (!order) return bad(res, 404, 'order not found');
  // pacing: spread the batch over N days (spam-safe) — ~25min apart inside
  // each day, next day's batch lands tomorrow. perDay=0 → all at once.
  const perDay = req.body?.perDay != null
    ? Math.max(0, Math.min(200, +req.body.perDay || 0))
    : (order.pace_per_day || 0);
  if (req.body?.perDay != null)
    await q(`UPDATE orders SET pace_per_day=$2 WHERE id=$1`, [order.id, perDay]).catch(() => {});
  const runAfter = i => new Date(Date.now() + (perDay ? Math.floor(i / perDay) * 86400000 + (i % perDay) * 1500000 : i * 60000));
  const list = manualTargets().filter(t => domains.includes(t.domain));
  let queued = 0;
  for (const [i, t] of list.entries()) {
    const r = await one(
      `INSERT INTO submissions (order_id, dir_name, domain, status, check_url, run_after, updated_at)
         VALUES ($1,$2,$3,'queued',$4,$5, now())
         ON CONFLICT (order_id, dir_name) DO UPDATE
           SET status=CASE WHEN submissions.status IN ('live','submitted','link_posted','pending_review','queued') THEN submissions.status ELSE 'queued' END,
               check_url=COALESCE(submissions.check_url, EXCLUDED.check_url),
               run_after=CASE WHEN submissions.status IN ('live','submitted','link_posted','pending_review','queued') THEN submissions.run_after ELSE EXCLUDED.run_after END,
               updated_at=now()
         RETURNING id, status`, [order.id, t.name.slice(0, 200), t.domain, t.submit, runAfter(i)]);
    if (r?.status === 'queued') queued++;
  }
  // flip a done/failed order back to queued so the worker picks it up
  await q(`UPDATE orders SET status='queued' WHERE id=$1 AND status IN ('done','paused','failed')`, [order.id]).catch(() => {});
  res.json({ ok: true, queued, total: list.length });
});

// Tampermonkey userscript: auto-solves captchas on any page using the configured
// solver key — install once, then just fill forms and captchas resolve themselves.
app.get('/api/admin/captcha-helper.user.js', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  const provider = process.env.DL_CAPSOLVER_KEY ? 'capsolver' : process.env.DL_2CAPTCHA_KEY ? '2captcha' : null;
  const key = (process.env.DL_CAPSOLVER_KEY || process.env.DL_2CAPTCHA_KEY || '').trim();
  res.type('application/javascript').send(`// ==UserScript==
// @name         RankViper Captcha Helper
// @version      1.1
// @match        *://*/*
// @grant        GM_xmlhttpRequest
// @connect      api.capsolver.com
// @connect      api.2captcha.com
// ==/UserScript==
// Auto-solves reCAPTCHA v2, hCaptcha and Cloudflare Turnstile while you work
// directory submissions by hand. Provider: ${provider || 'NONE — set DL_CAPSOLVER_KEY or DL_2CAPTCHA_KEY'}
(function () {
  const PROVIDER = ${JSON.stringify(provider)};
  const KEY = ${JSON.stringify(key)};
  if (!KEY) return console.warn('[RV-captcha] no solver key configured');
  const seen = new Set();
  const find = () => {
    const grab = sel => { const el = document.querySelector(sel); return el && (el.getAttribute('data-sitekey') || el.getAttribute('sitekey')); };
    const iframes = [...document.querySelectorAll('iframe[src]')].map(f => f.src).join(' ');
    let type = null, sitekey = grab('.cf-turnstile') || grab('.h-captcha') || grab('.g-recaptcha') || grab('[data-sitekey]');
    if (!sitekey) { const m = iframes.match(/[?&#]k=([0-9A-Za-z_-]{10,})/) || iframes.match(/[?&#]sitekey=([0-9A-Za-z_-]{10,})/); sitekey = m && m[1]; }
    if (grab('.cf-turnstile') || /challenges\\.cloudflare\\.com/.test(iframes)) type = 'turnstile';
    else if (grab('.h-captcha') || /hcaptcha\\.com/.test(iframes)) type = 'hcaptcha';
    else if (sitekey || /recaptcha\\/(api|enterprise)\\.js/.test(iframes + [...document.querySelectorAll('script[src]')].map(s => s.src).join(' '))) type = 'recaptcha';
    if (!type || !sitekey || seen.has(sitekey)) return;
    seen.add(sitekey);
    solve(type, sitekey);
  };
  const post = (url, body) => new Promise((ok, no) => GM_xmlhttpRequest({
    method: 'POST', url, headers: { 'Content-Type': 'application/json' },
    data: JSON.stringify(body), onload: r => { try { ok(JSON.parse(r.responseText)); } catch (e) { no(e); } }, onerror: no,
  }));
  const get = url => new Promise((ok, no) => GM_xmlhttpRequest({ method: 'GET', url, onload: r => ok(r.responseText), onerror: no }));
  const taskType = { recaptcha: 'ReCaptchaV2TaskProxyless', hcaptcha: 'HCaptchaTaskProxyless', turnstile: 'AntiTurnstileTaskProxyless' };
  // spend cap — every solve costs money; never burn more than 30/hour even
  // if a stray page keeps re-rendering a widget. Reset is automatic.
  const MAX_SOLVES_PER_HOUR = 30;
  const spendLog = () => { try { return JSON.parse(localStorage.getItem('rv_cap_log') || '[]').filter(t => Date.now() - t < 3600e3); } catch (e) { return []; } };
  async function solve(type, sitekey) {
    const url = location.href;
    const log = spendLog();
    if (log.length >= MAX_SOLVES_PER_HOUR) return console.warn('[RV-captcha] hourly solve cap reached (' + MAX_SOLVES_PER_HOUR + ') — solve this one by hand or wait');
    log.push(Date.now()); try { localStorage.setItem('rv_cap_log', JSON.stringify(log)); } catch (e) {}
    console.log('[RV-captcha] solving', type, sitekey.slice(0, 12) + '…', '(' + log.length + '/' + MAX_SOLVES_PER_HOUR + ' this hour)');
    let token = null;
    if (PROVIDER === 'capsolver') {
      const t = await post('https://api.capsolver.com/createTask', { clientKey: KEY, task: { type: taskType[type], websiteURL: url, websiteKey: sitekey } }).catch(() => null);
      if (!t || !t.taskId) return;
      for (let i = 0; i < 30; i++) {
        await new Promise(r => setTimeout(r, 4000));
        const g = await post('https://api.capsolver.com/getTaskResult', { clientKey: KEY, taskId: t.taskId }).catch(() => null);
        if (g && g.status === 'ready') { token = g.solution && (g.solution.gRecaptchaResponse || g.solution.token || g.solution.captchaResponse); break; }
      }
    } else if (PROVIDER === '2captcha') {
      const method = type === 'hcaptcha' ? 'hcaptcha' : type === 'turnstile' ? 'turnstile' : 'userrecaptcha';
      const r = await get('https://api.2captcha.com/in.php?key=' + KEY + '&method=' + method + '&sitekey=' + sitekey + '&pageurl=' + encodeURIComponent(url) + '&json=1').catch(() => null);
      let id = null; try { id = JSON.parse(r).request; } catch (e) {}
      if (!id || id === 'ERROR_WRONG_USER_KEY') return;
      for (let i = 0; i < 30; i++) {
        await new Promise(r => setTimeout(r, 5000));
        const g = await get('https://api.2captcha.com/res.php?key=' + KEY + '&action=get&id=' + id + '&json=1').catch(() => null);
        try { const j = JSON.parse(g); if (j.status === 1) { token = j.request; break; } } catch (e) {}
      }
    }
    if (!token) { seen.delete(sitekey); return console.warn('[RV-captcha] solve failed'); }
    // inject the token everywhere the widgets look for it
    document.querySelectorAll('textarea[name="g-recaptcha-response"], textarea[name="h-captcha-response"], textarea[name="cf-turnstile-response"], #g-recaptcha-response, #h-captcha-response, #cf-turnstile-response')
      .forEach(t => { t.value = token; t.innerHTML = token; t.dispatchEvent(new Event('input', { bubbles: true })); t.dispatchEvent(new Event('change', { bubbles: true })); });
    document.querySelectorAll('[data-sitekey]').forEach(el => {
      const cb = el.getAttribute('data-callback');
      if (cb && typeof window[cb] === 'function') try { window[cb](token); } catch (e) {}
    });
    if (window.___grecaptcha_cfg && window.___grecaptcha_cfg.clients) {
      for (const c of Object.values(window.___grecaptcha_cfg.clients)) {
        for (const o of [c.l, c.H, c.X, c.Z, c.S, c.U]) { const cb = o && o.callback; if (typeof cb === 'function') try { cb(token); } catch (e) {} }
      }
    }
    console.log('[RV-captcha] token injected — submit the form');
  }
  setInterval(find, 3000);
  find();
})();
`);
});

// mark fix-plan items resolved — dashboard progress → 100% as we complete fixes
app.post('/api/admin/fix-done/:publicId', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  const row = await one(`SELECT s.id, s.audit FROM orders o JOIN sites s ON s.id=o.site_id WHERE o.public_id=$1`, [req.params.publicId]);
  if (!row?.audit?.fixPlan?.length) return bad(res, 404, 'no fix plan on this order');
  const steps = Array.isArray(req.body?.steps) && req.body.steps.length ? new Set(req.body.steps.map(Number)) : null;
  row.audit.fixPlan = row.audit.fixPlan.map(f => steps && !steps.has(f.step) ? f : { ...f, resolved: true });
  await q(`UPDATE sites SET audit=$2::jsonb WHERE id=$1`, [row.id, JSON.stringify(row.audit)]);
  res.json({ ok: true, resolved: row.audit.fixPlan.filter(f => f.resolved).length, total: row.audit.fixPlan.length });
});

// force an order to run now (clears drip schedule)
app.post('/api/admin/run-now/:publicId', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  res.json({ ok: await runNow(req.params.publicId) });
});

// pause / resume / retry-failed
app.post('/api/admin/pause/:publicId', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  res.json(await pauseOrder(req.params.publicId));
});
app.post('/api/admin/resume/:publicId', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  res.json({ ok: await resumeOrder(req.params.publicId) });
});
app.post('/api/admin/retry/:publicId', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  res.json(await retryFailed(req.params.publicId));
});

// run an AI-citation check (day 0 baseline / day 30 report)
app.post('/api/admin/geo/:publicId', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  res.json(await runGeoCheck(req.params.publicId, +(req.query.day || 0)));
});

// re-verify listings live + dofollow (day-14 report / on-demand)
app.post('/api/admin/recheck/:publicId', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  const order = await one(`SELECT id FROM orders WHERE public_id=$1`, [req.params.publicId]);
  if (!order) return bad(res, 404, 'not found');
  res.json(await recheckOrder(order.id));
});

// generate traffic content drafts for the order's site
app.post('/api/admin/content/:publicId', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  const site = await one(`SELECT s.kit FROM sites s JOIN orders o ON o.site_id=s.id WHERE o.public_id=$1`, [req.params.publicId]);
  if (!site?.kit) return bad(res, 404, 'no kit');
  res.json(await generateDrafts(site.kit, { count: +(req.query.count || 3) }));
});

// --- bulk import: paid customers send a spreadsheet of URLs (.xlsx/.csv)
// columns (case-insensitive): url | website | domain · email · sku · country · days
// defaults come from form fields or ?query. days spreads each order's run over N days.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2_000_000 } });
app.post('/api/admin/import', upload.single('file'), async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  try {
    let rows = [];
    if (req.file) {
      const wb = xlsx.read(req.file.buffer, { type: 'buffer' });
      rows = xlsx.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
    } else if (req.body?.rows) {
      rows = req.body.rows; // JSON: [{email,url,sku,country,days}, ...]
    }
    const norm = r => {
      const o = {};
      for (const [k, v] of Object.entries(r)) o[k.toLowerCase().trim()] = v;
      return { email: o.email || o.mail, url: o.url || o.website || o.domain || o.site,
               sku: o.sku || o.plan, country: o.country, days: o.days || o.spread };
    };
    rows = rows.map(norm).filter(r => r.url);
    if (!rows.length) return bad(res, 400, 'no rows — need a file or JSON rows with at least a url column');
    const results = await bulkImport(rows, {
      email: req.body?.email || req.query.email,
      sku: req.body?.sku || req.query.sku,
      country: req.body?.country || req.query.country,
      days: +(req.body?.days || req.query.days || 0),
      paid: req.body?.paid !== false && req.query.paid !== '0',
      source: 'excel',
    });
    res.json({ imported: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results });
  } catch (e) {
    bad(res, 400, e.message);
  }
});

app.get('/o/:publicId', (_req, res) => res.sendFile(path.join(ROOT, 'web', 'order.html')));
app.get('/account', (_req, res) => res.sendFile(path.join(ROOT, 'web', 'account.html')));
app.get('/reset', (_req, res) => res.sendFile(path.join(ROOT, 'web', 'reset.html')));
app.get('/admin', (_req, res) => res.sendFile(path.join(ROOT, 'web', 'admin.html')));
app.get('/content', (_req, res) => res.sendFile(path.join(ROOT, 'web', 'content.html')));

// branded 404 for page requests — API routes return JSON above
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
  res.status(404).sendFile(path.join(ROOT, 'web', '404.html'));
});

export async function startServer() {
  await initSchema();
  await ensureCustomerIndex();
  const port = +(process.env.PORT || 4321);
  app.listen(port, () => console.log(`[api] ${BASE()}`));
}

if (process.argv[1] && process.argv[1].endsWith('api.mjs')) startServer();
