// server/confirm.mjs — the link between "awaiting-email" and confirmed:
// scan the signup inbox for each directory's verification email, click the
// link, then — when the directory gates completion behind a sign-in — log in
// with the deterministic creds and re-run the submission with the session.
import fs from 'node:fs';
import path from 'node:path';
import { q } from './db.mjs';
import { updateSubmission } from './queue.mjs';
import { findConfirmationLinks, clickConfirmation, inboxConfigured } from '../src/inbox.mjs';
import { credsFor, ROOT } from '../src/state.mjs';
import { launchBrowser, newContext, runDirectory } from '../src/run.mjs';
import { fillForm, submitForm, dismissOverlays } from '../src/fill.mjs';

// Links must belong to the directory that sent them — every dir shares one
// signup inbox, so domain matching keeps confirmations from crossing.
function linksForDomain(mails, domain) {
  const dom = (domain || '').toLowerCase().replace(/^www\./, '');
  const out = [];
  for (const m of mails || []) for (const l of m.links || []) {
    try {
      const host = new URL(l).hostname.toLowerCase().replace(/^www\./, '');
      if (host === dom || host.endsWith('.' + dom)) out.push(l);
    } catch { /* unparseable link — skip */ }
  }
  return out;
}

// Did the confirmation land on (or bounce to) a login form?
async function needsLogin(url) {
  if (/login|signin|sign-in|session|auth/i.test(url)) return true;
  const html = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0' },
    signal: AbortSignal.timeout(15000), redirect: 'follow',
  }).then(r => r.text()).catch(() => '');
  return /type=["']?password/i.test(html);
}

export async function confirmPass() {
  if (!inboxConfigured()) return 0;
  const subs = await q(
    `SELECT s.id, s.dir_name, s.domain, s.account_email, s.order_id,
            o.public_id, st.kit
     FROM submissions s
     JOIN orders o ON o.id = s.order_id
     JOIN sites st ON st.id = o.site_id
     WHERE s.status = 'awaiting-email' AND s.account_email IS NOT NULL
       AND s.updated_at < now() - interval '3 minutes'
       AND s.updated_at > now() - interval '2 days'
     ORDER BY s.updated_at LIMIT 20`);
  if (!subs.length) return 0;

  // one inbox scan per unique signup address (usually the single catch-all)
  const boxes = {};
  for (const e of [...new Set(subs.map(s => s.account_email.toLowerCase()))])
    boxes[e] = await findConfirmationLinks(e, { days: 2 }).catch(() => []);

  let browser = null, done = 0;
  try {
    for (const sub of subs) {
      const links = linksForDomain(boxes[sub.account_email.toLowerCase()], sub.domain);
      if (!links.length) continue;
      const res = await clickConfirmation(links[0]).catch(() => null);
      if (!res || res.status >= 400) continue;

      await q(`UPDATE submissions SET status='email-confirmed', check_url=$2,
               note='email confirmed — verification link clicked', updated_at=now()
               WHERE id=$1`, [sub.id, res.finalUrl]);
      console.log(`[confirm] ${sub.dir_name} email confirmed`);
      done++;

      // Sign-in-gated completion: log in, then re-run the submission with the
      // session — account-required dirs only reveal the real form after auth.
      if (!(await needsLogin(res.finalUrl).catch(() => false))) continue;
      const kit = typeof sub.kit === 'string' ? JSON.parse(sub.kit) : (sub.kit || {});
      const creds = credsFor(`order-${sub.public_id}`, sub.dir_name, kit);
      try {
        browser = browser || await launchBrowser({});
        const context = await newContext(browser, kit);
        const page = await context.newPage();
        await page.goto(res.finalUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
        await dismissOverlays(page);
        await fillForm(page, kit, creds); // email + password rules read ctx
        const btn = await submitForm(page);
        await page.close().catch(() => {});
        if (!btn) continue;
        await q(`UPDATE submissions SET note=note || ' + signed in' WHERE id=$1`, [sub.id]);
        // Session cookie lives in context — re-run the submission flow.
        const runDir = path.join(ROOT, 'runs', sub.public_id);
        fs.mkdirSync(runDir, { recursive: true });
        const entry = await runDirectory(context, { name: sub.dir_name, domain: sub.domain },
          kit, `order-${sub.public_id}`, runDir, { interactive: false });
        // keep email-confirmed unless the re-run reached a real outcome
        if (['submitted', 'awaiting-email', 'pending_review', 'already-listed', 'needs-manual', 'live', 'link_posted'].includes(entry.status))
          await updateSubmission(sub.order_id, sub.dir_name, entry);
        console.log(`[confirm] ${sub.dir_name} post-login re-run → ${entry.status}`);
        await context.close().catch(() => {});
      } catch (e) {
        console.log(`[confirm] ${sub.dir_name} sign-in failed: ${e.message}`);
      }
    }
  } finally {
    await browser?.close().catch(() => {});
  }
  return done;
}
