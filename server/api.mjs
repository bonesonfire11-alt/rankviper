// server/api.mjs — public API + static site + screenshot proof hosting.
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import multer from 'multer';
import xlsx from 'xlsx';
import 'dotenv/config';
import { initSchema } from './db.mjs';
import { ensureCustomerIndex, createOrder, markPaid, orderStatus, bulkImport, runNow, submitInfo } from './queue.mjs';
import { kitFromUrl } from './kitgen.mjs';
import { spunVariant } from '../src/variants.mjs';
import { SKUS, matchDirs } from './plans.mjs';
import { runGeoCheck } from './geo.mjs';
import { recheckOrder } from './recheck.mjs';
import { reviewLinks, reviewEmailTemplate } from './reviewpack.mjs';
import { generateDrafts } from '../src/content.mjs';
import { auditSite } from './onpage.mjs';
import { offpageAudit } from './offpage.mjs';
import { ROOT } from '../src/state.mjs';
import { q, one } from './db.mjs';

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
    await markPaid(publicId);
    res.json({ ok: true });
  } catch (e) {
    bad(res, 400, e.message);
  }
});

app.use(express.json({ limit: '256kb' }));
app.use(express.static(path.join(ROOT, 'web')));
app.use('/proof', express.static(path.join(ROOT, 'runs'), { maxAge: '1h' }));
app.use('/runs', express.static(path.join(ROOT, 'runs'), { maxAge: '1h' }));

const BASE = () => process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 4321}`;
const bad = (res, code, msg) => res.status(code).json({ error: msg });

// --- free preview: paste URL → generated kit summary + matched directory counts
app.post('/api/preview', async (req, res) => {
  try {
    const { url, country = 'us', segments = [] } = req.body || {};
    if (!url) return bad(res, 400, 'url required');
    const { info, kit } = await kitFromUrl(url, { country, segments });
    const counts = {};
    for (const sku of Object.keys(SKUS)) counts[sku] = matchDirs({ country, segments, sku }).length;
    const sample = matchDirs({ country, segments, sku: 'growth' }).slice(0, 12).map(d => ({ name: d.name, tier: d.tier }));
    const variants = sample.slice(0, 4).map(d => ({ dir: d.name, ...spunVariant(kit, d.name) }));
    res.json({
      site: { name: info.name, url: info.url, description: info.description },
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
const freeLimited = ip => {
  const now = Date.now(), h = (freeHits.get(ip) || []).filter(t => now - t < 86400000);
  freeHits.set(ip, [...h, now]);
  return h.length >= 3;
};

// --- free SEO score teaser (full report = 'audit' SKU $99.99)
app.post('/api/audit', async (req, res) => {
  try {
    const { url } = req.body || {};
    if (!url) return bad(res, 400, 'url required');
    const [a, off] = await Promise.all([auditSite(url), offpageAudit(url).catch(() => null)]);
    if (a.error) return bad(res, 502, a.error);
    const checks = a.checks.map(({ fix, ...c }) => ({ ...c, fixLocked: c.status !== 'pass' }));
    res.json({
      url: a.url, score: a.score, grade: a.grade, summary: a.summary, groups: a.groups,
      checks, lockedFixes: checks.filter(c => c.fixLocked).length, offpage: off,
      upsell: 'On-page fix — $99.99 · Off-page high-authority listings — $149.99 · Both — $199.99',
    });
  } catch (e) { bad(res, 500, e.message); }
});

// --- create order (checkout happens on payment provider; see webhook below)
app.post('/api/orders', async (req, res) => {
  try {
    const { email, url, sku = 'growth', country = 'us', segments = [], days = 0 } = req.body || {};
    if (!email || !url) return bad(res, 400, 'email and url required');
    if (!SKUS[sku]) return bad(res, 400, `sku must be one of ${Object.keys(SKUS).join(', ')}`);
    // free lead-magnet: one per customer, capped per IP, auto-queued
    if (sku === 'free') {
      if (freeLimited(req.ip)) return bad(res, 429, 'free limit reached for today');
      const prior = await one(
        `SELECT 1 FROM orders o JOIN customers c ON c.id=o.customer_id WHERE c.email=$1 AND o.sku='free'`, [email]);
      if (prior) return bad(res, 409, 'free listings already claimed for this email');
    }
    const { order, dirs } = await createOrder({ email, url, sku, country, segments,
      days: Math.max(0, Math.min(30, +days || 0)), autoQueue: sku === 'free' });
    if (SKUS[sku].priceCents === 0 || process.env.DEV_AUTO_PAID === '1') await markPaid(order.public_id);
    res.json({
      publicId: order.public_id,
      directories: dirs.length,
      dashboard: `${BASE()}/o/${order.public_id}`,
      checkoutUrl: order.checkout_url || null,
      devAutoPaid: process.env.DEV_AUTO_PAID === '1',
    });
  } catch (e) {
    bad(res, 500, e.message);
  }
});

// --- customer dashboard data
app.get('/api/orders/:publicId', async (req, res) => {
  const data = await orderStatus(req.params.publicId);
  if (!data) return bad(res, 404, 'order not found');
  res.json(data);
});

// --- review-link pack: ready-to-send "review us" links for claimed profiles
// buyer submits missing info (needs_info orders) — no admin key: the order id
// is the secret. Merges into the kit and queues the order when gaps clear.
app.post('/api/orders/:publicId/info', async (req, res) => {
  try { res.json(await submitInfo(req.params.publicId, req.body || {})); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

app.get('/api/orders/:publicId/reviewpack', async (req, res) => {
  const data = await orderStatus(req.params.publicId);
  if (!data) return bad(res, 404, 'order not found');
  const domain = new URL(data.order.site_url).hostname;
  res.json({
    links: reviewLinks(domain, data.order.site_name || domain),
    emailTemplate: reviewEmailTemplate(data.order.site_name || domain, domain),
  });
});

// --- lead capture: every free-check click stores email+url before the audit runs
app.post('/api/leads', async (req, res) => {
  try {
    const { email, url } = req.body || {};
    if (!email || !url) return bad(res, 400, 'email and url required');
    await q(`INSERT INTO leads (email, url) VALUES ($1,$2)`, [email.trim().toLowerCase(), url]);
    res.json({ ok: true });
  } catch (e) { bad(res, 500, e.message); }
});
app.post('/api/leads/score', async (req, res) => {
  try {
    const { email, url, score, auth } = req.body || {};
    await q(`UPDATE leads SET score=$3, auth_score=$4 WHERE id=(SELECT id FROM leads WHERE email=$1 AND url=$2 ORDER BY created_at DESC LIMIT 1)`,
      [(email||'').trim().toLowerCase(), url, score ?? null, auth ?? null]);
    res.json({ ok: true });
  } catch (e) { bad(res, 500, e.message); }
});

// --- admin (protect with ADMIN_KEY)
app.get('/api/admin/orders', async (req, res) => {
  if ((req.headers['x-admin-key'] || req.query.key) !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  const orders = await q(
    `SELECT o.public_id, o.sku, o.status, o.directories_count, o.created_at, c.email, s.url AS site_url,
            (SELECT count(*) FILTER (WHERE st.status IN ('submitted','awaiting-email')) FROM submissions st WHERE st.order_id=o.id) AS ok_count
     FROM orders o JOIN customers c ON c.id=o.customer_id JOIN sites s ON s.id=o.site_id
     ORDER BY o.created_at DESC LIMIT 100`);
  res.json({ orders });
});

// manually mark paid (admin / dev)
app.post('/api/admin/mark-paid/:publicId', async (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ADMIN_KEY) return bad(res, 401, 'unauthorized');
  res.json({ ok: await markPaid(req.params.publicId) });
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
app.get('/admin', (_req, res) => res.sendFile(path.join(ROOT, 'web', 'admin.html')));

export async function startServer() {
  await initSchema();
  await ensureCustomerIndex();
  const port = +(process.env.PORT || 4321);
  app.listen(port, () => console.log(`[api] ${BASE()}`));
}

if (process.argv[1] && process.argv[1].endsWith('api.mjs')) startServer();
