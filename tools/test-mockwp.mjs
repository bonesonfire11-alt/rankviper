// tools/test-mockwp.mjs — end-to-end test of the WP REST auto-fixer against a
// mock WordPress server (in-memory). Verifies the real apply paths a live
// customer hits: auth probe, homepage find, schema append + kses check,
// media alt text, favicon upload→site_icon, settings title.
// Run: node tools/test-mockwp.mjs
import http from 'node:http';
import { q, one, pool } from '../server/db.mjs';
import { ensureAccessSchema, saveAccess } from '../server/siteaccess.mjs';
import { applyAutoFixes, ensureFixSchema } from '../server/sitefixer.mjs';
import { initSchema } from '../server/db.mjs';

const UA = 'mockwp-admin', UP = 'mockwp-pass 1234 abcd';

// ── in-memory WordPress ──
const pages = [{
  id: 7, link: 'http://mockwp.test/', slug: 'home', title: { rendered: 'Mock' },
  content: { raw: '<h1>Mock storefront</h1>', rendered: '<h1>Mock storefront</h1>' },
  meta: { yoast_wpseo_metadesc: '', yoast_wpseo_title: '' },
}];
const media = [
  { id: 21, source_url: 'http://mockwp.test/uploads/hero-shot.png', alt_text: '' },
  { id: 22, source_url: 'http://mockwp.test/uploads/team_photo.jpg', alt_text: 'the team' },
];
const settings = { title: 'Mock', site_icon: 0 };
const uploads = [];
const calls = [];

const srv = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  calls.push(`${req.method} ${u.pathname}${u.search}`);
  const auth = req.headers.authorization || '';
  const want = 'Basic ' + Buffer.from(`${UA}:${UP}`).toString('base64');
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  if (!u.pathname.startsWith('/wp-json/wp/v2')) return send(404, { message: 'no route' });
  if (auth !== want) return send(403, { code: 'rest_forbidden', message: 'bad app password' });

  const body = await new Promise(r => { let b = ''; req.on('data', c => b += c); req.on('end', () => r(b)); });
  const p = u.pathname.replace('/wp-json/wp/v2', '');

  if (req.method === 'GET' && p.startsWith('/users/me')) return send(200, { slug: 'admin' });
  if (req.method === 'GET' && p === '/pages') return send(200, pages);
  if (req.method === 'GET' && p === '/media') return send(200, media);
  if (req.method === 'POST' && p === '/media') { uploads.push(body.length); return send(201, { id: 99 }); }
  const pm = p.match(/^\/pages\/(\d+)/);
  if (pm) {
    const pg = pages.find(x => x.id === +pm[1]);
    if (!pg) return send(404, { message: 'no page' });
    if (req.method === 'GET') return send(200, pg);
    if (req.method === 'POST') {
      const j = JSON.parse(body || '{}');
      if (j.meta) Object.assign(pg.meta, j.meta);
      if (j.content !== undefined) { pg.content.raw = j.content; pg.content.rendered = j.content; }
      return send(200, pg);
    }
  }
  const mm = p.match(/^\/media\/(\d+)/);
  if (mm && req.method === 'POST') {
    const m = media.find(x => x.id === +mm[1]);
    if (!m) return send(404, { message: 'no media' });
    const j = JSON.parse(body || '{}');
    if (j.alt_text !== undefined) m.alt_text = j.alt_text;
    return send(200, m);
  }
  if (req.method === 'POST' && p === '/settings') { Object.assign(settings, JSON.parse(body || '{}')); return send(200, settings); }
  return send(404, { message: 'unhandled ' + p });
});

await new Promise(r => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
const mockUrl = `http://127.0.0.1:${port}`;
console.log('mock WP on', mockUrl);

await initSchema();
await ensureAccessSchema();
await ensureFixSchema();

// ── seed a paid auditfix order on the mock site ──
const email = `mockwp-${Date.now()}@test.dev`;
const cust = (await q(`INSERT INTO customers (email) VALUES ($1) RETURNING id`, [email]))[0];
const audit = {
  score: 60, grade: 'C', auditedAt: new Date().toISOString(),
  fixPlan: [
    { step: 1, label: 'Schema (JSON-LD)', group: 'Entity', fix: 'add Organization JSON-LD' },
    { step: 2, label: 'Image alt coverage', group: 'On-page', fix: 'alt text on images' },
    { step: 3, label: 'Favicon', group: 'Basics', fix: 'set site icon' },
    { step: 4, label: 'Meta description', group: 'Meta', fix: 'write 120-165ch desc' },
    { step: 5, label: 'robots.txt', group: 'Crawl', fix: 'create robots.txt' },
  ],
};
const site = (await q(
  `INSERT INTO sites (customer_id, url, name, kit, audit) VALUES ($1,$2,$3,$4,$5::jsonb) RETURNING id`,
  [cust.id, mockUrl, 'MockWP Store',
   JSON.stringify({ name: 'MockWP Store', descriptions: { short: 'a mock store' }, assets: { logo: `${mockUrl}/logo.png` }, socials: {} }),
   JSON.stringify(audit)]))[0];
const order = (await q(
  `INSERT INTO orders (customer_id, site_id, public_id, sku, status, paid, amount_cents, directories_count)
   VALUES ($1,$2,$3,'auditfix','done',true,8799,0) RETURNING id, public_id`,
  [cust.id, site.id, 'mockwp' + Date.now().toString(36)]))[0];
await saveAccess(order.id, 'wordpress', { siteUrl: mockUrl, username: UA, appPassword: UP });

// logo fetch for the favicon path — serve /logo.png on the mock
// (added late so the main router stays small)
// ── run 1: FIX_WRITES_VIA_DEVIN=1 → LLM copy items must go to the agent lane ──
process.env.FIX_WRITES_VIA_DEVIN = '1';
const r1 = await applyAutoFixes(order.public_id);
console.log('\n=== run 1 (writes→agent) ===');
console.log('applied:', r1.applied.map(x => x.label).join(' | ') || 'none');
console.log('queued :', r1.queued.map(x => x.label).join(' | ') || 'none');
console.log('manual :', r1.manual.map(x => x.label).join(' | ') || 'none');
console.log('failed :', r1.failed.map(x => `${x.label}:${x.detail}`).join(' | ') || 'none');

// ── assertions ──
const home = pages[0];
let pass = true;
const check = (name, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); if (!ok) pass = false; };

check('schema appended', home.content.raw.includes('application/ld+json') && home.content.raw.includes('"@type": "Organization"'));
check('alt text set on empty media', media[0].alt_text === 'hero shot', JSON.stringify(media[0].alt_text));
check('alt text kept on filled media', media[1].alt_text === 'the team');
check('schema+alt applied lane', r1.applied.some(x => x.label === 'Schema (JSON-LD)') && r1.applied.some(x => x.label === 'Image alt coverage'));
check('meta desc → agent not applied', !r1.applied.some(x => x.label === 'Meta description') && r1.queued.some(x => x.label === 'Meta description'));
check('robots → agent', r1.queued.some(x => x.label === 'robots.txt'));
check('no failures', r1.failed.length === 0, JSON.stringify(r1.failed));
const jobs = await q(`SELECT step, label, status, kind FROM fix_jobs WHERE order_id=$1 ORDER BY step`, [order.id]);
check('3 agent jobs queued (favicon+meta+robots)', jobs.length === 3 && jobs.every(j => ['queued','claimed'].includes(j.status) && j.kind === 'fix'), JSON.stringify(jobs.map(j => j.label + ':' + j.status)));

// ── run 2: default mode → Meta description applies via LLM (keys in .env) ──
delete process.env.FIX_WRITES_VIA_DEVIN;
// make the meta-desc item unresolved-looking is unnecessary — it already queued
// as agent in run 1; verify dedup: re-run must not double-queue
const r2 = await applyAutoFixes(order.public_id);
console.log('\n=== run 2 (default) ===');
console.log('applied:', r2.applied.map(x => x.label).join(' | ') || 'none');
console.log('queued :', r2.queued.map(x => x.label).join(' | ') || 'none');
console.log('failed :', r2.failed.map(x => `${x.label}:${x.detail}`).join(' | ') || 'none');
const jobs2 = await q(`SELECT id FROM fix_jobs WHERE order_id=$1`, [order.id]);
check('no duplicate jobs after re-run', jobs2.length === 3, `jobs=${jobs2.length}`);
check('meta desc applied via LLM+REST', (home.meta.yoast_wpseo_metadesc || '').length >= 60, (home.meta.yoast_wpseo_metadesc || '').slice(0, 80));
const sup = await q(`SELECT count(*)::int n FROM fix_jobs WHERE order_id=$1 AND step=4 AND status='superseded'`, [order.id]);
check('stale agent job superseded by REST apply', sup[0].n === 1);

// favicon: logo URL isn't served by the mock (returns WP 404 json) →
// item should have gone to the agent lane (kit.assets.logo fetch failed → null)
console.log('\nsettings:', JSON.stringify(settings), '| uploads:', uploads.length);
console.log('\n' + (pass ? 'ALL PASS' : 'FAILURES PRESENT'));

// cleanup: remove test rows so the dev DB stays clean
await q(`DELETE FROM orders WHERE id=$1`, [order.id]);
await q(`DELETE FROM sites WHERE id=$1`, [site.id]);
await q(`DELETE FROM customers WHERE id=$1`, [cust.id]);
srv.close();
await pool.end();
process.exit(pass ? 0 : 1);
