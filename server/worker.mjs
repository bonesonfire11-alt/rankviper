// server/worker.mjs — polls Postgres for queued orders and runs the submission engine.
// One browser per order, directories processed sequentially (bot-friendly pacing).
import path from 'node:path';
import fs from 'node:fs';
import 'dotenv/config';
import { initSchema } from './db.mjs';
import { ensureCustomerIndex, claimOrder, updateSubmission, finishOrder, reauditDue } from './queue.mjs';
import { kitFromUrl } from './kitgen.mjs';
import { runGeoCheck, geoDue } from './geo.mjs';
import { recheckDue, monitorPass, recheckRecent, guaranteeDue } from './recheck.mjs';
import { journoPass } from './journos.mjs';
import { confirmPass } from './confirm.mjs';
import { q, one } from './db.mjs';
import { runDirectory, launchBrowser, newContext } from '../src/run.mjs';
import { llmVariant, kitWithVariant } from '../src/variants.mjs';
import { ROOT } from '../src/state.mjs';

const POLL_MS = +(process.env.WORKER_POLL_MS || 8000);
const MAX_DIRS = +(process.env.DL_MAX_DIRS || 0); // 0 = no cap (testing aid)
const DIR_DELAY_MS = +(process.env.DL_DIR_DELAY_MS || 2500);

const runDirFor = publicId => {
  const p = path.join(ROOT, 'runs', publicId);
  fs.mkdirSync(p, { recursive: true });
  return p;
};

// Realtime page read: re-scrape the customer's site at run start so listings
// reflect the site as it is NOW. Contact/signup email is preserved — changing
// it mid-order would break account continuity on directories already done.
async function freshKit(site) {
  try {
    const { kit } = await kitFromUrl(site.url, { country: site.country, segments: site.segments });
    const old = site.kit || {};
    kit.contact = { ...kit.contact, email: old.contact?.email || kit.contact.email,
                    signupEmailMode: old.contact?.signupEmailMode || kit.contact.signupEmailMode };
    await q(`UPDATE sites SET kit=$2 WHERE id=$1`, [site.id, JSON.stringify(kit)]);
    return kit;
  } catch {
    return site.kit;
  }
}

async function processOrder(job) {
  const { order, site, subs } = job;
  const kit = await freshKit(site);
  const runDir = runDirFor(order.public_id);
  const list = MAX_DIRS ? subs.slice(0, MAX_DIRS) : subs;
  console.log(`[worker] order ${order.public_id} (${order.sku}) — ${list.length} dirs, site ${site.url}`);

  // day-0 AI-citation baseline — before any listings exist.
  // paying SKUs only: the citation report is a paid feature, and each check
  // is 30 live engine probes — free tastes must not burn that budget.
  const hasGeo = await one(`SELECT 1 FROM geo_checks WHERE order_id=$1 AND day=0`, [order.id]);
  if (!hasGeo && order.sku !== 'free') runGeoCheck(order.public_id, 0).catch(() => {});
  const browser = await launchBrowser({ headed: process.env.DL_HEADED === '1' });
  try {
    const context = await newContext(browser, kit);
    for (const sub of list) {
      // one lookup answers two things: admin may have paused the order
      // mid-run (park it), or marked this row by hand (skip — don't trample
      // a manual live/submitted with an agent attempt)
      const flag = await one(
        `SELECT o.paused, s.status AS sub_status FROM orders o
           JOIN submissions s ON s.order_id=o.id AND s.dir_name=$2
          WHERE o.id=$1`, [order.id, sub.dir_name]);
      if (flag?.paused) {
        await q(`UPDATE orders SET status='paused' WHERE id=$1`, [order.id]);
        console.log(`[worker] order ${order.public_id} paused — parking`);
        return;
      }
      if (flag?.sub_status && flag.sub_status !== 'queued') {
        console.log(`[worker] ${sub.dir_name} → skipping (${flag.sub_status} set manually)`);
        continue;
      }
      const dir = { name: sub.dir_name, domain: sub.domain };
      try {
        // unique copy per directory — looks manual, avoids duplicate-content flags
        // pre-generated variant (devin variants job) wins — zero LLM spend.
        // VARIANT_LLM=1 re-enables the paid llmVariant fallback; default off —
        // the template spinner writes decent copy for free when devin's
        // variants haven't landed yet.
        const pre = typeof sub.variant === 'string' ? JSON.parse(sub.variant || 'null') : sub.variant;
        const variant = (pre?.short || pre?.medium ? pre : null)
          || (process.env.VARIANT_LLM === '1' ? await llmVariant(kit, sub.dir_name).catch(() => null) : null);
        const dirKit = variant ? kitWithVariant(kit, variant) : kit;
        if (variant) {
          await q(`UPDATE submissions SET variant=$3 WHERE order_id=$1 AND dir_name=$2`,
            [order.id, sub.dir_name, JSON.stringify(variant)]).catch(() => {});
        }
        const entry = await runDirectory(context, dir, dirKit, `order-${order.public_id}`, runDir, { interactive: false });
        await updateSubmission(order.id, sub.dir_name, entry);
        console.log(`[worker] ${sub.dir_name} → ${entry.status}`);
      } catch (e) {
        await updateSubmission(order.id, sub.dir_name, { status: 'failed', note: String(e.message || e).slice(0, 400) });
        console.log(`[worker] ${sub.dir_name} → failed: ${e.message}`);
      }
      await new Promise(r => setTimeout(r, DIR_DELAY_MS));
    }
  } finally {
    await browser.close().catch(() => {});
  }
  await finishOrder(order.id);
  console.log(`[worker] order ${order.public_id} done`);
}

// periodic maintenance: re-verify live links, monitoring subscriptions,
// day-30 AI-citation reports — runs when no order is waiting
let lastMaintenance = 0, lastConfirm = 0;
// confirm pass runs on its own faster clock — verification emails land
// within minutes and shouldn't wait for the slow maintenance loop. It fires
// between order claims AND while idle.
async function confirmTick() {
  if (Date.now() - lastConfirm < 2 * 60_000) return;
  lastConfirm = Date.now();
  const conf = await confirmPass().catch(e => (console.error('[maint] confirm:', e.message), 0));
  if (conf) console.log(`[maint] confirmed ${conf}`);
}
async function maintenance() {
  if (Date.now() - lastMaintenance < 10 * 60_000) return;
  lastMaintenance = Date.now();
  const rec = await recheckDue().catch(e => (console.error('[maint] recheck:', e.message), 0));
  const fresh = await recheckRecent().catch(e => (console.error('[maint] recent:', e.message), 0));
  const mon = await monitorPass().catch(e => (console.error('[maint] monitor:', e.message), 0));
  const geo = await geoDue().catch(e => (console.error('[maint] geo:', e.message), 0));
  const guar = await guaranteeDue().catch(e => (console.error('[maint] guarantee:', e.message), 0));
  const reaud = await reauditDue().catch(e => (console.error('[maint] reaudit:', e.message), 0));
  const { closeBrowser } = await import('./recheck.mjs');
  await closeBrowser().catch(() => {});
  const jour = await journoPass().catch(e => (console.error('[maint] journo:', e.message), 0));
  if (rec || fresh || mon || geo || reaud || jour || guar) console.log(`[maint] rechecked ${rec} old + ${fresh} recent, monitored ${mon}, geo ${geo}, re-audited ${reaud}, journo ${jour}, guarantee-flagged ${guar}`);

  // content autopilot: due articles + weekly visibility tracking
  const { runDueArticles } = await import('./contentengine.mjs');
  const arts = await runDueArticles().catch(e => (console.error('[maint] content:', e.message), []));
  if (arts.length) console.log(`[maint] content: ${arts.map(a => `${a.keyword}:${a.ok ? a.status : 'failed'}`).join(', ')}`);
  await visibilityWeekly().catch(e => console.error('[maint] visibility:', e.message));
  const { guardWeekly } = await import('./siteguard.mjs');
  await guardWeekly().catch(e => console.error('[maint] guard:', e.message));
  const { refreshSweep } = await import('./refresh.mjs');
  await refreshSweep().catch(e => console.error('[maint] refresh:', e.message));
  const { monthlyReports, whitelabelReports } = await import('./report.mjs');
  await monthlyReports().catch(e => console.error('[maint] report:', e.message));
  await whitelabelReports().catch(e => console.error('[maint] wl-report:', e.message));
  const { conciergeSweep, ratingSweep, pushDigestSweep } = await import('./concierge.mjs');
  const con = await conciergeSweep().catch(e => (console.error('[maint] concierge:', e.message), 0));
  const rat = await ratingSweep().catch(e => (console.error('[maint] ratings:', e.message), 0));
  const { guestPostSweep } = await import('./guestpost.mjs');
  const gp = await guestPostSweep().catch(e => (console.error('[maint] guestpost:', e.message), 0));
  if (gp) console.log(`[maint] guest posts auto-published: ${gp}`);
  const pd = await pushDigestSweep().catch(e => (console.error('[maint] push-digest:', e.message), 0));
  if (pd) console.log(`[maint] push digest: ${pd} orders have verified work waiting`);
  await catalogSweep().catch(e => console.error('[maint] catalog:', e.message));
  if (rat) console.log(`[maint] ratings refreshed: ${rat}`);
  if (con) console.log(`[maint] concierge checklists created: ${con}`);
  // post-purchase email sequence (day 1/3/30 — idempotent via order_emails PK)
  const { emailSweep } = await import('./seqmail.mjs');
  const seq = await emailSweep().catch(e => (console.error('[maint] seqmail:', e.message), 0));
  if (seq) console.log(`[maint] sequence emails sent: ${seq}`);
  // re-verify applied site fixes against the live page (score updates honestly)
  const { verifyDue } = await import('./sitefixer.mjs');
  const vf = await verifyDue().catch(e => (console.error('[maint] fix-verify:', e.message), 0));
  if (vf) console.log(`[maint] verified fixes on ${vf} orders`);
  // orphaned orders also recover here, so a worker crash mid-order self-heals
  // within one maintenance cycle instead of waiting for a manual restart
  const orphan = await q(
    `UPDATE orders SET status='queued' WHERE status='running' AND finished_at IS NULL
       AND COALESCE(started_at, now()) < now() - interval '30 minutes' RETURNING public_id`).catch(() => []);
  if (orphan.length) console.log(`[maint] recovered orphaned orders: ${orphan.map(o => o.public_id).join(', ')}`);
}

// weekly: re-probe the whole catalog for alive+free so "310 verified" stays
// honest. Runs as a child process (≈290 HTTP probes) so the worker isn't
// blocked; emails ops only when the dead/paid list changes.
async function catalogSweep() {
  const last = await one(`SELECT value FROM settings WHERE key='catalog_sweep_at'`).catch(() => null);
  if (last?.value && Date.now() - Date.parse(last.value) < 7 * 86400e3) return;
  await q(`INSERT INTO settings (key, value) VALUES ('catalog_sweep_at', $1)
     ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [new Date().toISOString()]).catch(() => {});
  const { spawn } = await import('child_process');
  const { readFileSync } = await import('fs');
  const child = spawn(process.execPath, ['scripts/verify-targets.mjs'], { stdio: 'ignore' });
  child.on('exit', async () => {
    try {
      const H = JSON.parse(readFileSync('data/target-health.json', 'utf8')).targets || {};
      const bad = Object.entries(H).filter(([, h]) => h.lane === 'dead' || h.lane === 'paid' || h.free === false)
        .map(([d, h]) => `${d} (${h.lane || (h.free === false ? 'paid' : '?')})`);
      const prev = (await one(`SELECT value FROM settings WHERE key='catalog_bad'`).catch(() => null))?.value || '';
      if (bad.join(',') !== prev) {
        await q(`INSERT INTO settings (key, value) VALUES ('catalog_bad', $1)
           ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [bad.join(',')]).catch(() => {});
        const { sendOps } = await import('./mail.mjs');
        await sendOps({
          subject: `RankViper — catalog re-check: ${bad.length} targets flagged dead/paid`,
          html: `<p style="font-size:14px;color:#3a463f">Weekly catalog sweep flagged <b>${bad.length}</b> targets as dead or paywalled — they no longer count toward the "free verified" total. Remove or fix them in manual-targets.json, then regenerate /directories/.</p>
            <p style="font-size:13px;color:#67726a;font-family:monospace">${bad.join('<br>') || 'none'}</p>`,
        });
      }
      console.log(`[maint] catalog sweep done — ${bad.length} flagged`);
    } catch (e) { console.error('[maint] catalog post-check:', e.message); }
  });
}

// weekly AI visibility score for every active content site
async function visibilityWeekly() {
  const rows = await q(
    `SELECT s.id, s.domain FROM content_sites s WHERE s.status='active'
       AND NOT EXISTS (SELECT 1 FROM visibility_checks v WHERE v.site_id=s.id AND v.created_at > now() - interval '7 days')`);
  if (!rows.length) return;
  const { visibilityScore } = await import('./visibility.mjs');
  for (const s of rows.slice(0, 5)) {
    try {
      const r = await visibilityScore({ url: s.domain });
      const probe = r.checks.find(c => c.answerExcerpt);
      await q('INSERT INTO visibility_checks(site_id, score, grade, checks, probe_answer, citations) VALUES ($1,$2,$3,$4,$5,$6)',
        [s.id, r.score, r.grade, JSON.stringify(r.checks), probe?.answerExcerpt || null, JSON.stringify(probe?.citations || [])]);
      console.log(`[maint] visibility ${s.domain}: ${r.score}/100`);
    } catch (e) { console.error(`[maint] visibility ${s.domain}:`, e.message); }
  }
}

export async function workerLoop() {
  await initSchema();
  await ensureCustomerIndex();
  // heartbeat — the ops workbench shows "agent online · Ns ago" off this.
  // setInterval (not the poll loop) so it keeps ticking mid-order too.
  const pulse = () => q(`INSERT INTO settings(key,value) VALUES('worker_pulse',$1)
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [new Date().toISOString()]).catch(() => {});
  pulse(); // immediate — "online" shows without waiting a cycle
  setInterval(pulse, 60_000).unref();
  // recover orders orphaned in 'running' by a worker restart/crash — they'd
  // otherwise never be claimed again since only queued/scheduled get picked up
  const orphan = await q(
    `UPDATE orders SET status='queued' WHERE status='running'
       AND (finished_at IS NULL) AND COALESCE(started_at, now()) < now() - interval '20 minutes' RETURNING public_id`)
    .catch(() => []);
  if (orphan.length) console.log(`[worker] recovered ${orphan.length} orphaned orders: ${orphan.map(o => o.public_id).join(', ')}`);
  console.log('[worker] polling for queued orders…');
  for (;;) {
    await confirmTick();
    const job = await claimOrder().catch(e => { console.error('[worker] claim error:', e.message); return null; });
    if (!job) { await maintenance(); await new Promise(r => setTimeout(r, POLL_MS)); continue; }
    await processOrder(job).catch(async e => {
      console.error(`[worker] order ${job.order.public_id} crashed:`, e.message);
      await finishOrder(job.order.id).catch(() => {});
    });
  }
}

// run directly: node server/worker.mjs
if (process.argv[1] && process.argv[1].endsWith('worker.mjs')) workerLoop();
