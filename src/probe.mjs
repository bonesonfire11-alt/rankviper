// probe.mjs — verify each directory 1-by-1 and analyze its submission requirements.
// Produces probe-results.json: per-directory reachability, submit URL, field
// inventory, and blockers (captcha / account / paywall / google-signin / email).
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, loadDirectories } from './state.mjs';
import { findSubmitLink } from './discover.mjs';
import { detectCaptcha, detectBotWall, dismissOverlays, detectPaywall } from './fill.mjs';
import { launchBrowser, newContext } from './run.mjs';

const RESULTS = path.join(ROOT, 'probe-results.json');

function loadResults() {
  try { return JSON.parse(fs.readFileSync(RESULTS, 'utf8')); } catch { return {}; }
}
function saveResults(r) {
  fs.writeFileSync(RESULTS, JSON.stringify(r, null, 2));
}

async function inventoryForms(page) {
  return page.evaluate(() => {
    const sig = node => {
      const bits = [node.name, node.id, node.placeholder, node.getAttribute('aria-label'), node.getAttribute('title')];
      if (node.id) { const l = document.querySelector(`label[for="${CSS.escape(node.id)}"]`); if (l) bits.push(l.innerText); }
      const pl = node.closest('label'); if (pl) bits.push(pl.innerText);
      const cell = node.closest('td'); const prev = cell?.previousElementSibling;
      if (prev && !prev.querySelector('input,textarea,select')) bits.push(prev.innerText);
      const wrap = node.closest('p, .field, .form-group, .form-field, li, tr');
      if (wrap) { const ls = wrap.querySelectorAll('label,.label,legend'); if (ls.length === 1) bits.push(ls[0].innerText); }
      return bits.filter(Boolean).join(' | ').slice(0, 120);
    };
    const forms = [...document.querySelectorAll('form')];
    const pickFields = scope => [...scope.querySelectorAll('input,textarea,select')]
      .filter(n => n.type !== 'hidden' && n.type !== 'submit' && n.type !== 'button')
      .map(n => ({
        tag: n.tagName.toLowerCase(), type: n.type || 'text',
        sig: sig(n), required: n.required || n.getAttribute('aria-required') === 'true',
        options: n.tagName === 'SELECT' ? [...n.options].slice(0, 12).map(o => o.innerText.trim()) : undefined,
      }));
    const inForms = forms.map(f => ({
      action: f.action, method: f.method,
      fields: pickFields(f),
      hasPassword: !!f.querySelector('input[type=password]'),
    }));
    // fields outside any <form> (JS-rendered apps)
    const loose = pickFields(document.body).filter(n => !inForms.some(f => f.fields.includes(n)));
    return { forms: inForms, looseCount: loose.length, loose: loose.slice(0, 30) };
  });
}

async function detectSignals(page) {
  const s = await page.evaluate(() => {
    const t = (document.body?.innerText || '').toLowerCase();
    const html = document.documentElement.innerHTML.toLowerCase();
    return {
      googleSignin: /sign in with google|continue with google|google-signin|google_signin/.test(html) || !!document.querySelector('[class*=google][class*=sign], button[class*=google], a[href*="accounts.google"]'),
      githubSignin: !!document.querySelector('a[href*="github.com/login"], button[class*=github]'),
      emailVerificationMention: /verify your email|confirm your email|check your inbox|activation (link|email)|sent you (an )?email/.test(t),
      pricingWords: (t.match(/\$\s?\d+/g) || []).slice(0, 5),
      paidTiers: /premium|featured|paid listing|express|sponsored|upgrade|plan:/.test(t),
      searchEngine: /search (the )?web|search engine/i.test(document.title || ''),
      registerLink: !!document.querySelector('a[href*="register"], a[href*="signup"], a[href*="sign-up"], a[href*="join"]'),
    };
  });
  s.captcha = await detectCaptcha(page);
  s.paywall = await detectPaywall(page);
  return s;
}

export async function probeOne(context, dir) {
  const page = await context.newPage();
  const r = { name: dir.name, domain: dir.domain, probedAt: new Date().toISOString() };
  try {
    let res;
    try {
      res = await page.goto(`https://${dir.domain}`, { waitUntil: 'domcontentloaded', timeout: 25000 });
    } catch {
      try { res = await page.goto(`https://www.${dir.domain}`, { waitUntil: 'domcontentloaded', timeout: 25000 }); }
      catch (e) { r.status = 'dead'; r.note = String(e.message).slice(0, 120); return r; }
    }
    r.httpStatus = res?.status();
    r.landedHost = new URL(page.url()).hostname;
    if (!r.landedHost.endsWith(dir.domain.replace(/^www\./, '')) && !dir.domain.endsWith(r.landedHost.replace(/^www\./, ''))) {
      r.status = 'redirected'; r.note = `lands on ${r.landedHost}`;
      return r;
    }
    if (await detectBotWall(page)) { r.status = 'botwall'; return r; }
    await dismissOverlays(page);

    let link = dir.submitUrl ? { href: `https://${dir.domain}${dir.submitUrl}`, text: '(preset)' } : await findSubmitLink(page);
    if (!link) {
      // fallback: try common submission paths
      const base = `https://${r.landedHost}`;
      const candidates = ['/submit', '/submit-site', '/submit-website', '/add', '/add-site', '/add-website', '/add-url', '/add-listing', '/add-business', '/add-company', '/listing/add', '/directory/submit', '/get-listed', '/claim', '/vendors', '/for-business', '/business', '/join', '/register', '/signup', '/advertise', '/suggest'];
      for (const p of candidates) {
        try {
          const resp = await page.request.get(base + p, { timeout: 10000, maxRedirects: 5 });
          if (resp.ok()) {
            const body = (await resp.text()).toLowerCase();
            if (/<form|<input|submit|listing|directory/.test(body)) { link = { href: base + p, text: '(path ' + p + ')' }; break; }
          }
        } catch { /* next candidate */ }
      }
    }
    if (!link) { r.status = 'no-submit-link'; return r; }
    r.submitUrl = link.href;
    r.submitLinkText = link.text?.slice(0, 60);

    try {
      await page.goto(link.href, { waitUntil: 'domcontentloaded', timeout: 20000 });
    } catch {
      await page.click(`a[href="${link.href}"]`).catch(() => {});
      await page.waitForLoadState('domcontentloaded').catch(() => {});
    }
    await page.waitForTimeout(1500);
    await dismissOverlays(page);
    r.finalUrl = page.url();
    if (await detectBotWall(page)) { r.status = 'botwall-at-submit'; return r; }

    const inv = await inventoryForms(page);
    r.forms = inv.forms.filter(f => f.fields.length);
    r.looseFields = inv.loose;
    r.signals = await detectSignals(page);

    // classify
    const sig = r.signals;
    if (r.paywall || sig.paywall) r.status = 'paid';
    else if (sig.captcha) r.status = 'ok-captcha';
    else if (sig.googleSignin) r.status = 'ok-google-signin';
    else r.status = 'ok';

    // what does the form actually ask for?
    const allFields = [...(r.forms || []).flatMap(f => f.fields), ...r.looseFields];
    r.requiredInfo = [...new Set(allFields.filter(f => f.required).map(f => f.sig.split('|')[0].trim() || f.type))].slice(0, 20);
    r.fieldCount = allFields.length;
    r.hasPassword = (r.forms || []).some(f => f.hasPassword) || allFields.some(f => f.type === 'password');
  } catch (e) {
    r.status = 'error';
    r.note = String(e.message || e).slice(0, 160);
  } finally {
    await page.close().catch(() => {});
  }
  return r;
}

export async function probeAll(opts = {}) {
  const dirs = loadDirectories();
  const results = loadResults();
  const targets = dirs.filter(d => {
    if (opts.only && !opts.only.includes(d.name.toLowerCase())) return false;
    if (opts.category && d.category !== opts.category) return false;
    if (!opts.reprobe && results[d.name]?.status?.startsWith('ok')) return false;
    return true;
  });
  const browser = await launchBrowser({ headed: opts.headed });
  const context = await newContext(browser, null);
  let done = 0;
  for (const dir of targets.slice(0, opts.limit || Infinity)) {
    const r = await probeOne(context, dir);
    results[dir.name] = r;
    saveResults(results);
    done++;
    const extra = r.fieldCount != null ? ` fields:${r.fieldCount}${r.hasPassword ? ' +acct' : ''}${r.signals?.captcha ? ' +captcha' : ''}${r.signals?.googleSignin ? ' +google' : ''}${r.signals?.paidTiers ? ' +paid-tiers' : ''}` : '';
    console.log(`[${done}] ${dir.name} → ${r.status}${extra}${r.note ? ' — ' + r.note : ''}`);
    await new Promise(r2 => setTimeout(r2, 600));
  }
  await browser.close();
  const tally = {};
  for (const r of Object.values(results)) tally[r.status] = (tally[r.status] || 0) + 1;
  console.log('\nProbe tally:', JSON.stringify(tally, null, 1));
  return results;
}
