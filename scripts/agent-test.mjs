// scripts/agent-test.mjs — run real directories through the full pipeline with
// the agent's step-by-step reasoning printed.
//   node scripts/agent-test.mjs <orderPublicId> "Dir A" "Dir B" [--write] [--agent-first]
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { q, one } from '../server/db.mjs';
import { updateSubmission } from '../server/queue.mjs';
import { launchBrowser, newContext, runDirectory } from '../src/run.mjs';
import { ROOT } from '../src/state.mjs';

process.env.DL_AGENT_TRACE = '1';
const args = process.argv.slice(2);
const write = args.includes('--write');
const agentFirst = args.includes('--agent-first');
const [pid, ...names] = args.filter(a => !a.startsWith('--'));
const order = await one(`SELECT o.id, o.public_id, s.kit FROM orders o JOIN sites s ON s.id=o.site_id WHERE o.public_id=$1`, [pid]);
if (!order) { console.error('order not found'); process.exit(1); }
const kit = typeof order.kit === 'string' ? JSON.parse(order.kit) : order.kit;
const runDir = path.join(ROOT, 'runs', order.public_id);
fs.mkdirSync(runDir, { recursive: true });
const browser = await launchBrowser({ headed: process.env.DL_HEADED === '1' });
const results = [];
for (const name of names) {
  const sub = await one(`SELECT dir_name, domain FROM submissions WHERE order_id=$1 AND dir_name=$2`, [order.id, name]);
  if (!sub) { console.log(`\n### ${name}: not in this order`); continue; }
  console.log(`\n### ${sub.dir_name} (${sub.domain})`);
  const context = await newContext(browser, kit);
  const t0 = Date.now();
  const entry = await runDirectory(context, { name: sub.dir_name, domain: sub.domain }, kit, `order-${order.public_id}`, runDir, { interactive: false, agentFirst })
    .catch(e => ({ status: 'failed', note: String(e.message || e) }));
  await context.close().catch(() => {});
  console.log(`=> ${entry.status} | ${(entry.note || '').slice(0, 300)}\n   final: ${entry.finalUrl || ''} | listing: ${entry.listingUrl || '-'} | ${Math.round((Date.now() - t0) / 1000)}s | agent steps: ${entry.agentTrace?.length ?? 0}`);
  if (write) await updateSubmission(order.id, sub.dir_name, entry);
  results.push([sub.dir_name, entry.status, entry.agentOutcome || '-', entry.agentTrace?.length ?? 0]);
}
await browser.close().catch(() => {});
console.log('\n=== SUMMARY ===');
for (const r of results) console.log(r[0].padEnd(22), r[1].padEnd(16), 'agent:', String(r[2]).padEnd(18), 'steps:', r[3]);
process.exit(0);
