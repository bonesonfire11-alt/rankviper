// src/memory.mjs — per-directory playbooks. When the agent completes a
// submission somewhere, we record the action sequence (clicks, fills, navs)
// and replay it deterministically on the next customer's run — free, fast,
// and immune to LLM variance. Falls back to the live agent if the page
// diverged since recording.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadJSON } from './state.mjs';

const PB = 'playbooks.json';

export function playbookFor(domain) {
  const pb = loadJSON(PB, {})[domain];
  return pb?.steps?.length ? pb.steps : null;
}

export function savePlaybook(domain, steps) {
  if (!domain || !steps?.length) return;
  const p = path.join(ROOT, PB);
  const all = loadJSON(PB, {});
  // keep the newest successful sequence per domain
  all[domain] = { steps: steps.slice(0, 30), savedAt: new Date().toISOString() };
  fs.writeFileSync(p, JSON.stringify(all, null, 2));
}

// Find an element matching a saved text signature across the broad selector —
// mirrors the agent's element set so indexes stay compatible.
const BROAD_SEL = 'a[href], button, input:not([type=hidden]), textarea, select, [role=button], [role=tab], [role=link], [role=option], [role=menuitem], [onclick], summary, li[data-value], [class*=card][onclick], [class*=selectable], [class*=option]';

async function findBySavedText(page, want) {
  if (!want) return null;
  const w = want.toLowerCase();
  const els = await page.$$(BROAD_SEL);
  for (const el of els) {
    if (!(await el.isVisible().catch(() => false))) continue;
    const txt = ((await el.evaluate(n => (n.innerText || n.value || n.placeholder || n.getAttribute('aria-label') || n.name || n.id || '').trim()).catch(() => '')) || '').toLowerCase();
    if (txt && (txt === w || txt.includes(w) || w.includes(txt))) return el;
  }
  return null;
}

// Replay a recorded sequence. Each step: {op, txt, value, url}. Returns
// 'done' if every step ran, 'diverged' on first failed step (caller falls
// back to the live agent), 'finished' when a terminal op was reached.
export async function replayPlaybook(page, steps, creds, kit) {
  for (const s of steps) {
    if (s.op === 'wait') { await page.waitForTimeout(+s.value || 1500); continue; }
    if (s.op === 'goto' && s.url) {
      await page.goto(s.url, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => null);
      await page.waitForTimeout(800);
      continue;
    }
    const el = await findBySavedText(page, s.txt);
    if (!el) return 'diverged';
    try {
      if (s.op === 'fill') {
        const v = s.valueKey ? ({ email: creds.signupEmail, password: creds.password, username: creds.username,
          name: kit.name, url: kit.url, phone: kit.contact?.phoneDisplay || kit.contact?.phone })[s.valueKey] : s.value;
        if (!v) return 'diverged';
        await el.fill(String(v));
      } else if (s.op === 'check') await el.check().catch(() => el.click());
      else if (s.op === 'select') await el.selectOption({ label: s.value }).catch(() => {});
      else if (s.op === 'click') {
        await el.click();
        await Promise.race([page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => null), page.waitForTimeout(2000)]);
      }
    } catch { return 'diverged'; }
  }
  return 'done';
}
