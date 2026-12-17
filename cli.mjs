#!/usr/bin/env node
// directory-launcher — DIY directory submission agent
// Usage:
//   node cli.mjs list [--category review|citation|catalog|deals|webdir|startup] [--fit high|med|low]
//   node cli.mjs run --site <id> [--only "Name1,Name2"] [--category c] [--limit N] [--headed] [--interactive] [--retry-all]
//   node cli.mjs status --site <id> [--json]
//   node cli.mjs check --site <id>
//   node cli.mjs assets --site <id>        (capture homepage screenshots for the kit)
import { loadDirectories, loadKit, loadState, saveEntry, ROOT } from './src/state.mjs';
import { runDirectory, newRunDir, launchBrowser, newContext } from './src/run.mjs';
import { checkAll } from './src/check.mjs';
import { probeAll } from './src/probe.mjs';
import { findConfirmationLinks, clickConfirmation, inboxConfigured } from './src/inbox.mjs';
import { solverConfigured } from './src/captcha.mjs';
import { saveEntry as saveEntryDirect } from './src/state.mjs';
import { chromium } from 'playwright-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';

chromium.use(StealthPlugin());
import path from 'node:path';
import fs from 'node:fs';

const args = process.argv.slice(2);
const cmd = args[0];
const flag = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true) : d; };
const has = n => args.includes(`--${n}`);

const dirs = loadDirectories();

if (cmd === 'list') {
  const cat = flag('category'), fit = flag('fit');
  let out = dirs.filter(d => (!cat || d.category === cat) && (!fit || d.fit === fit));
  const counts = {};
  for (const d of out) counts[d.category] = (counts[d.category] || 0) + 1;
  console.log(`${out.length} directories` + (cat ? ` in ${cat}` : '') + (fit ? ` fit=${fit}` : ''));
  for (const d of out) console.log(`  [${d.category}] ${d.name} — ${d.domain} (fit:${d.fit}, auth:${d.auth || '?'})${d.notes ? ' — ' + d.notes : ''}`);
  console.log('\nBy category:', JSON.stringify(counts));
} else if (cmd === 'run') {
  const siteId = flag('site');
  if (!siteId) { console.error('--site required'); process.exit(1); }
  const kit = loadKit(siteId);
  const state = loadState(siteId);
  const only = flag('only') ? String(flag('only')).split(',').map(s => s.trim().toLowerCase()) : null;
  const cat = flag('category');
  const limit = +flag('limit', 0) || Infinity;
  const retryAll = has('retry-all');
  const interactive = has('interactive');

  let targets = dirs.filter(d => {
    if (only) return only.includes(d.name.toLowerCase());
    if (cat && d.category !== cat) return false;
    if (d.auth === 'manual') return false; // claim flows skipped in auto runs
    if (d.status === 'claimed') return false;
    const s = state[d.name]?.status;
    if (!retryAll && ['submitted', 'awaiting-email'].includes(s)) return false;
    return true;
  }).slice(0, limit);

  console.log(`Running ${targets.length} directories for ${kit.name} (${siteId})`);
  const runDir = await newRunDir(siteId);
  console.log(`Proof → ${path.relative(ROOT, runDir)}/`);

  const browser = await launchBrowser({ headed: has('headed') });
  const context = await newContext(browser, kit);
  const results = {};
  for (const [i, dir] of targets.entries()) {
    process.stdout.write(`[${i + 1}/${targets.length}] ${dir.name}… `);
    const entry = await runDirectory(context, dir, kit, siteId, runDir, { interactive });
    results[entry.status] = (results[entry.status] || 0) + 1;
    console.log(`${entry.status} (${entry.elapsedSec}s)${entry.note ? ' — ' + entry.note : ''}`);
    await new Promise(r => setTimeout(r, 800)); // politeness delay
  }
  await browser.close();
  console.log('\nDone:', JSON.stringify(results, null, 1));
} else if (cmd === 'status') {
  const siteId = flag('site');
  if (!siteId) { console.error('--site required'); process.exit(1); }
  const state = loadState(siteId);
  const rows = Object.entries(state);
  if (has('json')) { console.log(JSON.stringify(state, null, 2)); process.exit(0); }
  const byStatus = {};
  for (const [name, e] of rows) (byStatus[e.status] = byStatus[e.status] || []).push(name);
  console.log(`${rows.length} directories touched for ${siteId}\n`);
  for (const [status, names] of Object.entries(byStatus).sort((a, b) => b[1].length - a[1].length)) {
    console.log(`${status} (${names.length}):`);
    for (const n of names) console.log(`   ${n}${state[n].note ? ' — ' + state[n].note : ''}${state[n].check?.live ? ' [LIVE' + (state[n].check.dofollow ? ',dofollow' : '') + ']' : ''}`);
  }
} else if (cmd === 'probe') {
  const only = flag('only') ? String(flag('only')).split(',').map(s => s.trim().toLowerCase()) : null;
  await probeAll({ only, category: flag('category'), limit: +flag('limit', 0) || undefined, reprobe: has('reprobe'), headed: has('headed') });
} else if (cmd === 'confirm') {
  const siteId = flag('site');
  if (!siteId) { console.error('--site required'); process.exit(1); }
  if (!inboxConfigured()) { console.error('Set DL_IMAP_HOST, DL_IMAP_USER, DL_IMAP_PASS first'); process.exit(1); }
  const state = loadState(siteId);
  for (const [name, e] of Object.entries(state)) {
    if (e.status !== 'awaiting-email') continue;
    const email = e.account?.email;
    if (!email) continue;
    try {
      const mails = await findConfirmationLinks(email);
      const link = mails.flatMap(m => m.links)[0];
      if (!link) { console.log(`· ${name}: no confirmation email yet`); continue; }
      const r = await clickConfirmation(link);
      saveEntryDirect(siteId, name, { status: 'email-confirmed', confirmedUrl: r.finalUrl });
      console.log(`✓ ${name}: confirmed via ${mails[0].subject} (HTTP ${r.status})`);
    } catch (err) {
      console.log(`✗ ${name}: ${String(err.message || err).slice(0, 100)}`);
    }
  }
} else if (cmd === 'check') {
  const siteId = flag('site');
  if (!siteId) { console.error('--site required'); process.exit(1); }
  const { checked, live } = await checkAll(siteId);
  console.log(`\nChecked ${checked}, live: ${live}`);
} else if (cmd === 'assets') {
  const siteId = flag('site');
  if (!siteId) { console.error('--site required'); process.exit(1); }
  const kit = loadKit(siteId);
  const outDir = path.join(ROOT, 'kits', 'assets');
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch();
  for (const [name, w, h] of [['1280x800', 1280, 800], ['1200x630', 1200, 630], ['512x512', 512, 512]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    const page = await ctx.newPage();
    await page.goto(kit.url, { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const file = `${siteId}-home-${name}.png`;
    await page.screenshot({ path: path.join(outDir, file) });
    await ctx.close();
    console.log(`captured kits/assets/${file}`);
  }
  await browser.close();
} else if (cmd === 'server') {
  const { startServer } = await import('./server/api.mjs');
  await startServer();
} else if (cmd === 'worker') {
  const { workerLoop } = await import('./server/worker.mjs');
  await workerLoop();
} else if (cmd === 'kit') {
  const url = flag('url') || args[1];
  if (!url) { console.error('usage: node cli.mjs kit <url>'); process.exit(1); }
  const { kitFromUrl } = await import('./server/kitgen.mjs');
  const { info, kit } = await kitFromUrl(url);
  console.log(JSON.stringify({ info, kit }, null, 2));
} else if (cmd === 'pitch') {
  const siteId = flag('site');
  const only = flag('only');
  const { loadTargets, buildPitch } = await import('./src/pitch.mjs');
  const kit = loadKit(siteId || 'topantivirussales');
  const targets = loadTargets().filter(t => !only || t.name.toLowerCase().includes(String(only).toLowerCase()));
  for (const t of targets) console.log(`\n=== ${t.name} (${t.domain}, ${t.guidelines}) ===\n` + buildPitch(kit, t));
} else {
  console.log(`directory-launcher — DIY directory submission agent

Commands:
  list [--category c] [--fit f]     Show target directories
  probe [opts]                      Verify each directory 1-by-1: alive, submit page, field map, blockers (opts: --only, --category, --limit, --reprobe, --headed)
  run --site <id> [opts]            Submit to directories (opts: --only, --category, --limit, --headed, --interactive, --retry-all)
  confirm --site <id>               Poll inbox, auto-click verification links for awaiting-email entries
  status --site <id> [--json]       Show submission state
  check --site <id>                 Re-check submitted listings for live links
  assets --site <id>                Capture homepage screenshots for the kit
  kit <url>                         Generate a listing kit preview from any URL
  pitch --site <id> [--only name]   Generate guest-post outreach emails
  server                            Start the product API + website (needs DATABASE_URL)
  worker                            Start the order-processing worker (needs DATABASE_URL)

Env: DL_IMAP_* (inbox for confirm) · DL_CAPSOLVER_KEY or DL_2CAPTCHA_KEY (captcha solver) · DL_SECRET (password derivation)

Kits live in kits/<id>.json. Targets live in directories.json. State in submissions.json. Proof in runs/.`);
}
