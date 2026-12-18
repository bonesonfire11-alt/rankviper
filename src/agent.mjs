// src/agent.mjs — the "human" driver. A vision model reads the real page
// (screenshot + visible text + every interactive element with its label,
// value and state), decides what a person would do next, and acts — step by
// step through the WHOLE journey: find the entry point → create an account →
// read the verification email → sign in → fill the listing form → submit →
// confirm. The outcome it reports must be backed by text quoted from the page.
import { askVision, parseJSON, llmConfigured } from './llm.mjs';
import { detectPaywall, detectCaptcha, detectBotWall, dismissOverlays } from './fill.mjs';
import { solveCaptcha, solverConfigured } from './captcha.mjs';
import { findOtpCode, findConfirmationLinks, linksForDomain, inboxConfigured } from './inbox.mjs';

export const agentEnabled = () => llmConfigured() && process.env.DL_AGENT !== '0';
const AGENT_MODEL = () => process.env.AGENT_MODEL || undefined;
const TRACE = () => process.env.DL_AGENT_TRACE === '1';

// Hard stop on controls that spend money, whatever the model says.
const PAY_HARD = /\b(pay now|pay \$|pay with|checkout|check out|purchase|buy now|add to cart|upgrade|billing|paypal|donate|order now|place order)\b/i;

const EL_SEL = 'a[href], button, input:not([type=hidden]), textarea, select, [contenteditable=true], [role=button], [role=tab], [role=link], [role=option], [role=menuitem], [role=checkbox], [role=radio], [role=combobox], [onclick], summary, label[for], li[data-value], [class*=card][onclick], [class*=selectable], [class*=option]';

// Snapshot the page the way a person takes it in: what it says, what can be
// typed into (with labels, current values, required flags, dropdown options)
// and what can be clicked (with link targets). Every listed element is tagged
// data-rv="<n>" so an element number always resolves to the exact node.
async function pageState(page) {
  return page.evaluate((SEL) => {
    document.querySelectorAll('[data-rv]').forEach(n => n.removeAttribute('data-rv'));
    const clean = s => (s || '').trim().replace(/\s+/g, ' ');
    const rectOf = n => {
      const r = n.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      const st = getComputedStyle(n);
      if (st.display === 'none' || st.visibility === 'hidden' || +st.opacity === 0) return null;
      return r;
    };
    const labelOf = n => {
      let t = '';
      if (n.id) { const l = document.querySelector(`label[for="${CSS.escape(n.id)}"]`); if (l) t = l.innerText; }
      if (!t) { const l = n.closest('label'); if (l) t = l.innerText; }
      const lb = n.getAttribute('aria-labelledby');
      if (!t && lb) t = lb.split(/\s+/).map(id => document.getElementById(id)?.innerText || '').join(' ');
      if (!t) t = n.getAttribute('aria-label') || '';
      if (!t) {
        let w = n.parentElement;
        for (let i = 0; i < 3 && w && !t; i++, w = w.parentElement) {
          const wt = clean(w.innerText);
          if (wt && wt.length < 90) t = wt;
        }
      }
      return clean(t).slice(0, 80);
    };
    const KEY = /sign|log ?in|regist|join|submit|add|list|claim|creat|start|continue|next|account|free|business|suggest|post|get|save|send|verify|confirm|finish|publish|skip|agree|accept/i;
    const dialog = [...document.querySelectorAll('[role=dialog],[aria-modal=true],.modal,.modal-dialog,[class*=Modal],[class*=popup]')].find(d => rectOf(d) && d.innerText.trim().length > 20) || null;
    const cand = [];
    let order = 0;
    document.querySelectorAll(SEL).forEach(n => {
      order++;
      if (n.closest('#__rv_marks')) return;
      const isFile = n.tagName === 'INPUT' && (n.type || '').toLowerCase() === 'file';
      const r = rectOf(n) || (isFile ? (n.parentElement?.getBoundingClientRect() || { top: 0, bottom: 1, x: 0, y: 0, width: 1, height: 1 }) : null);
      if (!r || r.bottom < -innerHeight || r.top > innerHeight * 3.5) return;
      const tag = n.tagName.toLowerCase();
      const type = (n.getAttribute('type') || '').toLowerCase();
      const field = /^(textarea|select)$/.test(tag) || n.isContentEditable
        || (tag === 'input' && !/^(submit|button|image|reset)$/.test(type));
      let desc, prio = 1;
      if (field) {
        const bits = [`${tag}${type ? ':' + type : ''}`];
        const lab = labelOf(n);
        if (lab) bits.push(`label="${lab}"`);
        if (n.placeholder) bits.push(`placeholder="${clean(n.placeholder).slice(0, 50)}"`);
        if (n.name) bits.push(`name=${n.name.slice(0, 30)}`);
        if (n.required || n.getAttribute('aria-required') === 'true') bits.push('REQUIRED');
        if (type === 'checkbox' || type === 'radio') bits.push(n.checked ? 'CHECKED' : 'unchecked');
        else if (tag === 'select') {
          const opts = [...n.options].map(o => clean(o.text)).filter(Boolean);
          bits.push(`selected="${clean(n.options[n.selectedIndex]?.text || '')}"`);
          bits.push(`options=[${opts.slice(0, 25).join(' | ')}${opts.length > 25 ? ` | …+${opts.length - 25} more` : ''}]`);
        } else if (type === 'password') bits.push(n.value ? 'value=(filled)' : 'EMPTY');
        else if (type === 'file') bits.push(n.files?.length ? `ATTACHED (${n.files[0].name})` : 'NO FILE — use upload', n.accept ? `accept=${n.accept.slice(0, 30)}` : '');
        else bits.push(n.value ? `value="${clean(n.value).slice(0, 40)}"` : (n.isContentEditable && clean(n.innerText) ? `value="${clean(n.innerText).slice(0, 40)}"` : 'EMPTY'));
        if (n.disabled || n.readOnly) bits.push('disabled');
        desc = bits.join(' ');
        prio = 3;
      } else {
        const txt = clean(n.innerText || n.value || n.getAttribute('aria-label') || n.title || n.querySelector('img[alt]')?.alt || '').slice(0, 70);
        if (!txt) return;
        // nested clickables (span in a button) repeat their parent — keep one
        const par = n.parentElement?.closest('a[href],button,[role=button]');
        if (par && clean(par.innerText).slice(0, 70) === txt) return;
        let href = '';
        if (tag === 'a') { try { const u = new URL(n.href); href = (u.host !== location.host ? u.host : '') + u.pathname.slice(0, 50); } catch { /* no href */ } }
        const kind = tag === 'a' ? 'link' : (tag === 'button' || type === 'submit' || n.getAttribute('role') === 'button') ? 'button' : tag;
        desc = `${kind} "${txt}"${href ? ` → ${href}` : ''}${n.disabled ? ' disabled' : ''}`;
        prio = (kind === 'button' || KEY.test(txt)) ? 2 : 1;
      }
      const inDialog = dialog && dialog.contains(n);
      if (inDialog) { prio += 2; desc += ' (in dialog)'; }
      if (r.top > innerHeight) desc += ' (below fold)';
      else if (r.bottom < 0) desc += ' (above)';
      cand.push({ n, r, desc, prio, order });
    });
    // keep every field + the most relevant clickables, then restore DOM order
    const keep = cand.sort((a, b) => b.prio - a.prio || a.order - b.order).slice(0, 110).sort((a, b) => a.order - b.order);
    const els = [], marks = [];
    keep.forEach((c, i) => {
      c.n.setAttribute('data-rv', String(i + 1));
      els.push(`[${i + 1}] ${c.desc}`);
      if (c.r.bottom > 0 && c.r.top < innerHeight) marks.push({ i: i + 1, x: c.r.x, y: c.r.y, w: c.r.width, h: c.r.height });
    });
    const body = clean(document.body?.innerText || '');
    const frames = [...document.querySelectorAll('iframe[src]')].filter(f => rectOf(f) && f.getBoundingClientRect().height > 150)
      .map(f => f.src).filter(s => /^https?:/.test(s) && !/recaptcha|hcaptcha|turnstile|challenges\.cloudflare|youtube|vimeo|doubleclick|googletagmanager|facebook\.com\/plugins/i.test(s)).slice(0, 4);
    return {
      title: document.title,
      url: location.href,
      text: (dialog ? `[DIALOG OPEN] ${clean(dialog.innerText).slice(0, 1500)} [PAGE BEHIND] ` : '') + body.slice(0, 3800),
      fullText: body.slice(0, 20000),
      errors: [...document.querySelectorAll('.error,.errors,.alert,[role=alert],.invalid-feedback,.field-error,.help-block,.notification,.toast,.flash,.message,[class*=error],[class*=Error]')]
        .filter(n => rectOf(n)).map(n => clean(n.innerText).slice(0, 160)).filter(Boolean).slice(0, 6),
      els, marks, frames,
      scroll: { y: Math.round(scrollY), max: Math.round(document.documentElement.scrollHeight - innerHeight) },
    };
  }, EL_SEL).catch(() => null);
}

// Set-of-Marks: numbered badges over on-screen elements so the vision model
// can match what it sees to the element list.
async function paintMarks(page, marks) {
  await page.evaluate(ms => {
    const host = document.createElement('div');
    host.id = '__rv_marks';
    Object.assign(host.style, { position: 'absolute', inset: '0', zIndex: 2147483647, pointerEvents: 'none' });
    ms.forEach(m => {
      const b = document.createElement('div');
      b.textContent = String(m.i);
      Object.assign(b.style, {
        position: 'absolute', left: `${m.x + scrollX - 2}px`, top: `${m.y + scrollY - 2}px`,
        background: '#e11d48', color: '#fff', font: 'bold 11px/14px monospace',
        padding: '1px 4px', borderRadius: '4px', boxShadow: '0 0 0 1px #fff',
      });
      host.appendChild(b);
      const box = document.createElement('div');
      Object.assign(box.style, {
        position: 'absolute', left: `${m.x + scrollX}px`, top: `${m.y + scrollY}px`,
        width: `${m.w}px`, height: `${m.h}px`, border: '1.5px solid #e11d48',
        borderRadius: '3px', boxSizing: 'border-box',
      });
      host.appendChild(box);
    });
    document.documentElement.appendChild(host);
  }, marks).catch(() => {});
}
const clearMarks = page => page.evaluate(() => document.getElementById('__rv_marks')?.remove()).catch(() => {});
const elementAt = (page, idx) => page.$(`[data-rv="${+idx}"]`).catch(() => null);

// The customer's logo, downloaded once per run to a temp file for uploads.
const logoCache = new Map();
async function logoFile(kit) {
  const url = kit.assets?.logo;
  if (!url) return null;
  if (logoCache.has(url)) return logoCache.get(url);
  const os = await import('node:os'); const fs = await import('node:fs'); const path = await import('node:path');
  const r = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'Mozilla/5.0' } }).catch(() => null);
  if (!r?.ok) { logoCache.set(url, null); return null; }
  const ct = r.headers.get('content-type') || '';
  const ext = /svg/.test(ct) ? 'svg' : /jpe?g/.test(ct) ? 'jpg' : /webp/.test(ct) ? 'webp' : 'png';
  const p = path.join(os.tmpdir(), `rv-logo-${(kit.domain || 'site').replace(/[^a-z0-9]/gi, '')}.${ext}`);
  fs.writeFileSync(p, Buffer.from(await r.arrayBuffer()));
  logoCache.set(url, p);
  return p;
}

const decode = s => (s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

function kitContext(kit, creds) {
  const c = kit.contact || {};
  const d = kit.descriptions || {};
  const cats = [kit.category?.primary, ...(kit.categories || [])].filter(Boolean);
  const kws = kit.keywords || kit.category?.keywords || [];
  return [
    `business / product name: ${kit.name || ''}`,
    `website url: ${kit.url || ''}`,
    `account email: ${creds.signupEmail}   ← use for EVERY email field (signup, login, contact)`,
    `account password: ${creds.password}   ← same value for "confirm password"`,
    (creds.passwordTries || []).length > 1 ? `sign-in passwords to try IN ORDER if login fails: ${creds.passwordTries.join(' | ')}   (accounts created earlier may use one of the later ones)` : '',
    `username: ${creds.username}   (if taken use: ${creds.usernameAlt})`,
    `contact first name: ${c.firstName || ''}`,
    `contact last name: ${c.lastName || ''}`,
    `phone: ${c.phoneDisplay || c.phone || ''}`,
    `street address: ${c.address1 || ''}`,
    `city: ${c.city || ''}`,
    `state/region: ${c.stateName || c.state || ''}`,
    `zip/postal code: ${c.zip || ''}`,
    `country: ${c.countryName || c.country || kit.country || ''}`,
    `tagline: ${decode(kit.tagline)}`,
    `short description: ${decode(d.short || kit.descriptionShort).slice(0, 200)}`,
    `full description: ${decode(d.long || d.medium || kit.descriptionLong).slice(0, 600)}`,
    `categories: ${cats.join(', ')}`,
    `founding year: ${kit.founded || ''}`,
    `team size: ${kit.employees || ''}`,
    `keywords/tags: ${kws.slice(0, 10).join(', ')}`,
    `logo image url: ${kit.assets?.logo || ''}`,
    `social profiles: ${(kit.socials || []).join(', ')}`,
  ].filter(l => !/:\s*$/.test(l)).join('\n');
}

const PROMPT = (c, st, facts, history) => `You operate a real web browser as a careful, patient human. Your job: get the business below LISTED on the directory "${c.dirName}" (${c.domain}) using only FREE options. Finish the whole journey — do not stop at a half-way page.

BUSINESS DATA — use these exact values, never invent facts:
${kitContext(c.kit, c.creds)}
For a required field with no matching data choose the closest sensible option for things like category, founding year, team size or revenue band. NEVER invent contact facts — phone, email, street address, person names. If a required phone/address field has no data above, report verdict blocked with outcome "needs_info" and name the missing field in the note.

THE USUAL JOURNEY (sites differ — read what THIS page asks for):
1. FIND THE ENTRY. Every site names it differently: "Submit", "Add listing", "Add your site/tool/business/startup", "List your business", "Get listed", "Claim your business", "Suggest a site", "Add URL", "Post", "For business", "Advertise", "Join", "Sign up", "Register", "Get started", "Create account", "Subscribe (free membership)". Look in the header, footer and menus. Choose the one that leads to a FREE listing.
2. ACCOUNT. If the site requires an account, create one with the account email + password above (prefer a "business/vendor/owner" account over "customer/reviewer/buyer"). ALWAYS choose email signup — never "Continue with Google/Facebook/Apple/LinkedIn". If it says the email is already registered, an account exists: SIGN IN with the same email + password instead — if the first password is rejected, try the next password from the list given (max one attempt per password).
3. EMAIL VERIFICATION. If the page says to check your inbox, confirm your email, or enter a code that was emailed: use the "check_email" action. It reads the inbox and either opens the confirmation link in this browser or gives you the code to type.
4. SIGN IN again if the site asks, using the same email + password.
5. LISTING FORM. Once signed in (or if no account is needed) reach the listing form — use "open_submit_page" to return to the directory's submit page if you landed on a dashboard or homepage. Read every field's label, fill ALL required fields and any optional field you have data for, tick required terms/consent boxes, pick the FREE / basic plan, pick the best-fitting category.
6. SUBMIT and read the result. If validation errors appear, read them, fix exactly those fields, and submit again.
7. Choice dialogs ("what brings you here?", "I am a…"): pick the option meaning you want to LIST / SELL / PROMOTE a business — never hire, buy or review.

CURRENT PAGE
URL: ${st.url}
TITLE: ${st.title}
SCROLL: ${st.scroll.y}px of ${st.scroll.max}px
${st.errors.length ? `ERRORS / ALERTS SHOWN: ${st.errors.join(' | ')}\n` : ''}VISIBLE TEXT: ${st.text || '(empty)'}
${st.frames.length ? `EMBEDDED FORMS (iframes — "goto" one of these URLs if the form lives inside it): ${st.frames.join(' , ')}\n` : ''}
ELEMENTS (numbers match the red badges in the screenshot; elements marked "below fold" are further down the page but can still be used):
${st.els.join('\n') || '(none — try scroll, wait or open_submit_page)'}
${facts.length ? `\nFACTS SO FAR:\n- ${facts.join('\n- ')}\n` : ''}${history.length ? `\nYOUR PREVIOUS STEPS (oldest first):\n${history.join('\n')}\n` : ''}
ACTIONS you may use (max 8 per turn; a turn ends at the first click/press/goto/check_email/open_submit_page because the page changes — so batch all fills/selects/checks BEFORE the click):
- {"op":"fill","element":N,"value":"text"}        type into a field (replaces its content)
- {"op":"select","element":N,"value":"option text"}  choose a dropdown option (copy the option text exactly)
- {"op":"check","element":N}                      tick a checkbox / radio
- {"op":"click","element":N}                      click a link / button / card
- {"op":"press","value":"Enter"}                  press a key (Enter, Tab, Escape)
- {"op":"scroll","value":"down"}                  scroll (down/up) to see more
- {"op":"goto","value":"https://…"}               open a URL on this directory (or an embedded-form URL listed above)
- {"op":"upload","element":N}                    attach the business logo to a file-upload field (logo / image / photo)
- {"op":"check_email"}                            read the verification email (opens the link or returns the code)
- {"op":"open_submit_page"}                       go to the directory's submit/add-listing page
- {"op":"wait"}                                   wait 3s for the page to finish loading

HARD RULES
- Never pay, never enter card details, never choose a paid / premium / featured plan. If ONLY paid options exist → blocked, reason "paywall".
- Use ONLY element numbers that appear in the ELEMENTS list. If the field you expect is not listed it is not on this page yet — scroll, click the control that reveals it, or move on. Never guess numbers.
- Do not re-fill a field that already shows the correct value. Do not repeat an action that already failed — try a different route.
- Only claim success when the page itself says so. "evidence" must be an EXACT quote copied from the VISIBLE TEXT above.

Reply with ONLY this JSON:
{"page":"what this page is, in a few words","thought":"what it asks for and what you will do next","verdict":"continue|done|blocked","outcome":"submitted|pending_review|already_listed|awaiting_email|paywall|captcha|phone_verification|social_login_only|no_free_listing|needs_info|site_error|stuck","evidence":"exact quote from the page proving the outcome (required when verdict is done)","actions":[...],"note":"one short line for the dashboard"}
outcome meanings — submitted: the listing/site was submitted and the page confirms it. pending_review: submitted and the page says it awaits review/approval. already_listed: the site says this business/URL already exists. awaiting_email: an email verification is required and check_email found nothing yet. Use verdict "continue" (outcome "") while there is still something useful to do.`;

// Steps the agent actually executed — recorded as a replayable playbook.
export let lastExecuted = [];

const valueKey = (v, kit, creds) =>
  v === creds.signupEmail ? 'email' : v === creds.password ? 'password'
  : (v === creds.username || v === creds.usernameAlt) ? 'username'
  : v === kit.url ? 'url' : v === kit.name ? 'name'
  : v === (kit.contact?.phoneDisplay || kit.contact?.phone) ? 'phone' : null;

const norm = s => (s || '').toLowerCase().replace(/[\s\u00a0]+/g, ' ').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").trim();
const sameSite = (url, domain) => {
  try { const h = new URL(url).hostname.replace(/^www\./, ''); const d = (domain || '').replace(/^www\./, ''); return h === d || h.endsWith('.' + d) || d.endsWith('.' + h); } catch { return false; }
};

// Read the signup inbox for this directory's verification mail: open the
// confirmation link in THIS browser session (so the session becomes verified
// / signed in), or hand the model the emailed code.
async function checkEmail(page, c, state) {
  if (!inboxConfigured()) return 'check_email: inbox is not configured';
  for (let i = 0; i < 6; i++) {
    const mails = (await findConfirmationLinks(c.creds.signupEmail, { days: 1 }).catch(() => [])).reverse();
    const links = linksForDomain(mails, c.domain, { trustAll: c.creds.signupEmail !== process.env.DL_SIGNUP_EMAIL }).filter(l => !/unsubscribe|preferences|privacy|terms|\.(png|jpg|gif|css)(\?|$)/i.test(l) && !state.openedLinks.has(l));
    if (links.length) {
      state.openedLinks.add(links[0]);
      await page.goto(links[0], { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => null);
      await page.waitForTimeout(2500);
      state.emailVerified = true;
      return `check_email: found the verification email and OPENED its confirmation link — now on ${page.url()}`;
    }
    const otp = await findOtpCode(c.creds.signupEmail, { minutes: 20 }).catch(() => null);
    if (otp?.code && !state.usedCodes.has(otp.code)) {
      state.usedCodes.add(otp.code);
      state.emailVerified = true;
      return `check_email: the email ("${(otp.subject || '').slice(0, 60)}") contains verification code ${otp.code} — type it into the code field`;
    }
    await page.waitForTimeout(10000);
  }
  return 'check_email: no verification email has arrived yet (waited 60s)';
}

async function runActions(page, actions, st, c, state) {
  const log = [];
  for (const a of (actions || []).slice(0, 8)) {
    try {
      if (a.op === 'wait') { await page.waitForTimeout(3000); log.push('waited'); continue; }
      if (a.op === 'scroll') {
        await page.mouse.wheel(0, /up/i.test(a.value || '') ? -700 : 700); await page.waitForTimeout(700);
        log.push(`scrolled ${/up/i.test(a.value || '') ? 'up' : 'down'}`); break;
      }
      if (a.op === 'press') {
        const k = /^(enter|tab|escape)$/i.test(a.value || '') ? a.value[0].toUpperCase() + a.value.slice(1).toLowerCase() : 'Enter';
        await page.keyboard.press(k); log.push(`pressed ${k}`); break;
      }
      if (a.op === 'upload') {
        const file = await logoFile(c.kit);
        if (!file) { log.push('upload FAILED (business has no logo image)'); continue; }
        let inp = a.element ? await elementAt(page, +a.element) : null;
        const isFile = inp && await inp.evaluate(n => n.tagName === 'INPUT' && n.type === 'file').catch(() => false);
        if (!isFile) inp = await page.$('input[type=file]');
        if (!inp) { log.push('upload FAILED (no file input on the page)'); continue; }
        await inp.setInputFiles(file).catch(e => log.push('upload FAILED (' + String(e.message).slice(0, 40) + ')'));
        await page.waitForTimeout(1500);
        log.push(`uploaded the business logo`);
        continue;
      }
      if (a.op === 'check_email') { log.push(await checkEmail(page, c, state)); break; }
      if (a.op === 'open_submit_page') {
        await page.goto(c.submitUrl, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => null);
        log.push(`opened submit page ${c.submitUrl}`); break;
      }
      if (a.op === 'goto') {
        const u = String(a.value || '');
        if (!/^https?:\/\//.test(u) || !(sameSite(u, c.domain) || st.frames.includes(u))) { log.push(`goto ${u.slice(0, 60)} REFUSED (off-site)`); continue; }
        await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => null);
        log.push(`went to ${u.slice(0, 80)}`); break;
      }
      const idx = +a.element;
      const el = idx ? await elementAt(page, idx) : null;
      const sig = st.els[idx - 1]?.replace(/^\[\d+\]\s*/, '').slice(0, 70) || `element ${idx}`;
      if (!el) { log.push(`${a.op} [${idx}] FAILED (no such element)`); continue; }
      const label = sig.match(/label="([^"]+)"/)?.[1] || sig.match(/"([^"]+)"/)?.[1] || sig;
      await el.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
      if (a.op === 'fill') {
        const v = String(a.value ?? '');
        await el.fill(v, { timeout: 4000 }).catch(async () => {
          await el.click({ timeout: 3000 }).catch(() => {});
          await page.keyboard.press('Control+A').catch(() => {});
          await page.keyboard.type(v, { delay: 12 });
        });
        lastExecuted.push({ op: 'fill', txt: label, value: a.value, valueKey: valueKey(a.value, c.kit, c.creds), url: st.url });
        log.push(`filled [${idx}] ${label.slice(0, 30)}`);
      } else if (a.op === 'check') {
        await el.check({ timeout: 3000 }).catch(() => el.click({ timeout: 3000 }).catch(() => el.evaluate(n => n.click())));
        lastExecuted.push({ op: 'check', txt: label, url: st.url });
        log.push(`checked [${idx}] ${label.slice(0, 30)}`);
      } else if (a.op === 'select') {
        const want = norm(String(a.value ?? ''));
        const ok = await el.evaluate((n, w) => {
          if (n.tagName !== 'SELECT') return false;
          const t = o => o.text.trim().toLowerCase().replace(/\s+/g, ' ');
          const o = [...n.options].find(o => t(o) === w) || [...n.options].find(o => t(o).includes(w) || (w.includes(t(o)) && t(o).length > 2));
          if (!o) return false;
          n.value = o.value;
          n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }, want).catch(() => false);
        if (!ok) {
          // typeahead/combobox (country pickers, category search): type the value,
          // wait for the suggestion list, click the matching option
          const isInput = await el.evaluate(n => /^(input|textarea)$/.test(n.tagName)).catch(() => false);
          if (isInput) {
            await el.click({ timeout: 2000 }).catch(() => {});
            await el.fill(String(a.value), { timeout: 3000 }).catch(async () => { await page.keyboard.type(String(a.value), { delay: 18 }); });
            await page.waitForTimeout(1300);
            const picked = await page.evaluate(w => {
              const t = s => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
              const items = [...document.querySelectorAll('[role=option],[role=listbox] li,[class*=suggestion],[class*=autocomplete] li,.select2-results__option,[class*=dropdown-menu] li,[class*=option]')]
                .filter(n => n.offsetParent && t(n.innerText).length > 0 && t(n.innerText).length < 80);
              const it = items.find(n => t(n.innerText) === w)
                || items.find(n => t(n.innerText).startsWith(w))
                || items.find(n => t(n.innerText).includes(w));
              if (it) { it.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); it.click(); return (it.innerText || '').trim().slice(0, 60); }
              return null;
            }, want).catch(() => null);
            if (picked) { lastExecuted.push({ op: 'select', txt: label, value: a.value, url: st.url }); log.push(`typeahead picked "${picked}" for [${idx}]`); }
            else log.push(`typeahead [${idx}]: typed "${a.value}" — no suggestion matched yet`);
            break;
          }
          await el.click({ timeout: 3000 }).catch(() => {});
          log.push(`select [${idx}] "${a.value}" — not a native dropdown / no such option; clicked it open instead`); break;
        }
        lastExecuted.push({ op: 'select', txt: label, value: a.value, url: st.url });
        log.push(`selected "${a.value}" in [${idx}]`);
      } else if (a.op === 'click') {
        const elTxt = (await el.evaluate(n => (n.innerText || n.value || '').trim()).catch(() => '')) || '';
        if (PAY_HARD.test(elTxt)) { log.push(`click [${idx}] "${elTxt.slice(0, 30)}" REFUSED (payment control)`); continue; }
        state.popupUrl = null;
        await el.click({ timeout: 5000 }).catch(async () => {
          const b = await el.boundingBox().catch(() => null);
          if (b) await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2).catch(() => {});
          else await el.evaluate(n => n.click()).catch(() => {});
        });
        lastExecuted.push({ op: 'click', txt: label, url: st.url });
        await Promise.race([page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => null), page.waitForTimeout(2500)]);
        // link opened a new tab → follow it in this page so the journey continues
        if (state.popupUrl) { await page.goto(state.popupUrl, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => null); log.push(`clicked [${idx}] "${label.slice(0, 30)}" (opened ${state.popupUrl.slice(0, 60)})`); }
        else log.push(`clicked [${idx}] "${label.slice(0, 30)}"`);
        break;
      }
    } catch (e) { log.push(`${a.op} [${a.element ?? ''}] FAILED (${String(e.message || e).slice(0, 50)})`); }
  }
  return log;
}

const DONE = ['submitted', 'pending_review', 'already_listed', 'awaiting_email'];

// Drive the whole journey: read → think → act → re-read, until the page
// proves an outcome or the agent is genuinely blocked.
// ctx: { kit, creds, dirName, domain, submitUrl, hint, maxSteps }
// → { outcome, evidence, note, trace, steps, emailVerified }
export async function agentJourney(page, ctx) {
  if (!agentEnabled()) return null;
  const c = { maxSteps: 18, ...ctx };
  const state = { openedLinks: new Set(), usedCodes: new Set(), emailVerified: false, popupUrl: null };
  const facts = c.hint ? [c.hint] : [];
  const history = [], trace = [];
  const captchaAt = new Set();
  lastExecuted = [];
  let repeats = 0, lastKey = '', badEvidence = 0, result = null;

  const onPopup = async p => {
    await p.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
    const u = p.url();
    await p.close().catch(() => {});
    // legal/docs popups (terms, privacy, help) are dead ends, not flow pages —
    // following them hijacks the main tab mid-registration
    if (/^https?:/.test(u) && !/terms|privacy|policy|legal|imprint|impressum|faq|help|docs|support|guidelines|conditions/i.test(u)) state.popupUrl = u;
  };
  page.context().on('page', onPopup);
  const finish = (outcome, note, evidence) => ({ outcome, note, evidence, trace, steps: trace.length, emailVerified: state.emailVerified });

  try {
    for (let i = 0; i < c.maxSteps; i++) {
      await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
      await dismissOverlays(page);
      // bot-protection interstitial: wait it out / tick the checkbox like a person
      if (await detectBotWall(page).catch(() => false)) {
        let cleared = false;
        for (let w = 0; w < 4 && !cleared; w++) {
          const fr = await page.$('iframe[src*="challenges.cloudflare.com"], iframe[title*="challenge" i]').catch(() => null);
          const b = fr && await fr.boundingBox().catch(() => null);
          if (b) await page.mouse.click(b.x + 28, b.y + b.height / 2).catch(() => {});
          await page.waitForTimeout(5000);
          cleared = !(await detectBotWall(page).catch(() => false));
        }
        if (!cleared) { result = finish('bot_wall', `bot-protection challenge on ${page.url().slice(0, 70)} would not clear`); break; }
      }
      const cardForm = await page.$('input[autocomplete*="cc-"], input[name*="card" i][name*="number" i], iframe[src*="js.stripe.com"], iframe[src*="braintree"], iframe[name*="card" i]').catch(() => null);
      if (cardForm) { result = finish('paywall', 'directory asked for card details — stopped before payment'); break; }
      if (await detectPaywall(page).catch(() => false)) facts.push(`${page.url().slice(0, 70)} shows prices — pick a FREE / basic option if one exists; if every option costs money report blocked/paywall`);
      // solve a captcha once per page — the widget stays visible after a solve
      const capKey = page.url().split('#')[0];
      if (!captchaAt.has(capKey) && await detectCaptcha(page).catch(() => false)) {
        captchaAt.add(capKey);
        const solved = solverConfigured() && captchaAt.size <= 4 && await solveCaptcha(page).catch(() => false);
        facts.push(solved ? `captcha on ${capKey.slice(0, 60)} is SOLVED — ignore the widget and go on to submit` : `captcha on ${capKey.slice(0, 60)} could NOT be solved — try submitting anyway; if the site rejects it report blocked/captcha`);
      }
      let st = await pageState(page);
      if (!st || (!st.els.length && !st.fullText)) { await page.waitForTimeout(3000); st = await pageState(page); }
      if (!st) { result = finish('site_error', 'page could not be read'); break; }
      await paintMarks(page, st.marks);
      const png = await page.screenshot({ type: 'png', fullPage: false }).then(b => b.toString('base64')).catch(() => null);
      await clearMarks(page);
      if (!png) { result = finish('site_error', 'no screenshot'); break; }

      const raw = await askVision(PROMPT(c, st, facts, history.slice(-12)), png, { maxTokens: 1400, model: AGENT_MODEL(), json: true }).catch(() => null);
      const plan = parseJSON(raw);
      if (!plan) { history.push(`${i + 1}. (model reply unreadable)`); if (++repeats > 2) { result = finish('stuck', 'agent: model replies unreadable'); break; } continue; }

      const step = { n: i + 1, url: st.url, page: plan.page, thought: plan.thought, verdict: plan.verdict, outcome: plan.outcome };
      trace.push(step);

      if (plan.verdict === 'done' && DONE.includes(plan.outcome)) {
        // success must be provable from the page — no hallucinated wins
        const ev = norm(plan.evidence);
        const proven = plan.outcome === 'awaiting_email' || (ev.length >= 8 && norm(st.fullText).includes(ev));
        if (proven && (plan.outcome !== 'submitted' && plan.outcome !== 'pending_review' || lastExecuted.length || c.allowPassiveDone)) {
          result = finish(plan.outcome, plan.note || plan.thought, plan.evidence); break;
        }
        if (++badEvidence >= 2) { result = finish('stuck', `agent claimed "${plan.outcome}" but the page text does not prove it`); break; }
        history.push(`${i + 1}. You said done/${plan.outcome} but ${proven ? 'you have not submitted anything yet' : 'your evidence quote is NOT on the page'}. Keep working, or quote the exact confirmation text.`);
        step.rejected = true;
        continue;
      }
      if (plan.verdict === 'blocked') { result = finish(DONE.includes(plan.outcome) ? 'stuck' : (plan.outcome || 'stuck'), plan.note || plan.thought); break; }

      const key = `${st.url}|${(st.els || []).slice(0, 8).join('~')}|${JSON.stringify(plan.actions || [])}`;
      if (key === lastKey) {
        if (++repeats >= 2) { result = finish('stuck', `agent: no progress — ${plan.note || plan.thought || ''}`); break; }
        history.push(`${i + 1}. You repeated the exact same actions and the page did not change — do something DIFFERENT.`);
        continue;
      }
      lastKey = key;
      const log = await runActions(page, plan.actions, st, c, state);
      step.did = log;
      if (TRACE()) console.log(`   [agent ${i + 1}] ${st.url.slice(0, 70)}\n      page: ${plan.page}\n      think: ${plan.thought}\n      did: ${log.join('; ') || '(nothing)'}`);
      history.push(`${i + 1}. on ${st.url.slice(0, 80)} — ${(plan.thought || '').slice(0, 140)} → ${log.join('; ') || 'no action taken'}`);
      if (!log.length) { if (++repeats >= 2) { result = finish('stuck', `agent: nothing actionable — ${plan.note || ''}`); break; } }
    }
  } finally {
    page.context().off('page', onPopup);
  }
  if (!result) result = finish('stuck', `agent: ran out of steps (${c.maxSteps}) — last: ${trace.at(-1)?.thought?.slice(0, 120) || ''}`);
  if (TRACE()) console.log(`   [agent] RESULT ${result.outcome} — ${result.note || ''}${result.evidence ? ` — "${result.evidence}"` : ''}`);
  return result;
}

// Back-compat wrapper: returns a short note string.
export async function agentRepair(page, kit, creds, dirName, maxSteps = 8) {
  const domain = (() => { try { return new URL(page.url()).hostname.replace(/^www\./, ''); } catch { return ''; } })();
  const r = await agentJourney(page, { kit, creds, dirName, domain, submitUrl: page.url(), maxSteps });
  return r ? `agent: ${r.outcome} — ${r.note || ''}` : null;
}
