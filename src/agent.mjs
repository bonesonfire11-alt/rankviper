// src/agent.mjs — the "human" driver. A vision model reads the real page
// (screenshot + full visible text + numbered interactive elements), decides
// what a human would do next, and acts — repeatedly, until the submission is
// done or genuinely blocked. Registration flows, choice modals, login walls,
// multi-step forms: it walks them like a person.
import { askVision, parseJSON, llmConfigured } from './llm.mjs';
import { detectPaywall, detectCaptcha, dismissOverlays } from './fill.mjs';
import { solveCaptcha, solverConfigured } from './captcha.mjs';

export const agentEnabled = () => llmConfigured() && process.env.DL_AGENT !== '0';

const PAY_RE = /pay|checkout|purchase|buy|cart|upgrade|premium|billing|paypal|stripe|donate|subscribe|pricing|featured/i;

// Snapshot the page like a human sees it: title/url, all visible text, and a
// NUMBERED list of every interactive element in the viewport. The same query
// is replayed in elementAt() to turn the model's element number into a handle.
const EL_SEL = 'a[href], button, input:not([type=hidden]), textarea, select, [role=button], [role=tab], [role=link], [role=option], [role=menuitem], [onclick], summary, li[data-value], [class*=card][onclick], [class*=selectable], [class*=option]';

async function pageState(page) {
  return page.evaluate((SEL) => {
    const els = [];
    const marks = [];
    document.querySelectorAll(SEL).forEach(n => {
      if (els.length >= 90) return;
      const r = n.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < -50 || r.top > innerHeight + 50) return;
      const st = getComputedStyle(n);
      if (st.display === 'none' || st.visibility === 'hidden' || +st.opacity === 0) return;
      const txt = (n.innerText || n.value || n.placeholder || n.getAttribute('aria-label') || n.title || n.name || n.id || '').trim().replace(/\s+/g, ' ').slice(0, 60);
      const tag = n.tagName.toLowerCase();
      const type = n.type ? `:${n.type}` : '';
      marks.push({ x: r.x, y: r.y, w: r.width, h: r.height });
      els.push(`${tag}${type}${txt ? ` "${txt}"` : ''}`);
    });
    return {
      title: document.title,
      url: location.href,
      text: (document.body?.innerText || '').replace(/\s+/g, ' ').slice(0, 2600),
      errors: [...document.querySelectorAll('.error,.alert,[role=alert],.invalid-feedback,.field-error,.help-block,.notification,.toast')]
        .map(n => n.innerText.trim()).filter(Boolean).slice(0, 5),
      els: els.map((t, i) => `[${i + 1}] ${t}`),
      marks,
    };
  }, EL_SEL).catch(() => null);
}

// Set-of-Marks: draw numbered badges over every interactive element so the
// vision model can literally point at what it wants — no text guessing.
async function paintMarks(page, marks) {
  await page.evaluate(ms => {
    const host = document.createElement('div');
    host.id = '__rv_marks';
    Object.assign(host.style, { position: 'absolute', inset: '0', zIndex: 2147483647, pointerEvents: 'none' });
    ms.forEach((m, i) => {
      const b = document.createElement('div');
      b.textContent = String(i + 1);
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

// Resolve the model's element number back to a handle (same collect order).
async function elementAt(page, idx) {
  const h = await page.evaluateHandle((i, SEL) => {
    const list = [];
    document.querySelectorAll(SEL).forEach(n => {
      if (list.length >= 90) return;
      const r = n.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < -50 || r.top > innerHeight + 50) return;
      const st = getComputedStyle(n);
      if (st.display === 'none' || st.visibility === 'hidden' || +st.opacity === 0) return;
      list.push(n);
    });
    return list[i - 1] || null;
  }, idx, EL_SEL).catch(() => null);
  return h?.asElement?.() || null;
}

function kitContext(kit, creds) {
  const c = kit.contact || {};
  return [
    `business name: ${kit.name || ''}`,
    `website url: ${kit.url || ''}`,
    `signup email: ${creds.signupEmail}  ← use THIS for every email field`,
    `password: ${creds.password}`,
    `username: ${creds.username} (if rejected/taken use: ${creds.usernameAlt})`,
    `phone: ${c.phoneDisplay || c.phone || ''}`,
    `contact person: ${c.firstName || ''} ${c.lastName || ''}`.trim(),
    `address: ${[c.address1, c.city, c.stateName || c.state, c.zip, c.country].filter(Boolean).join(', ')}`,
    `tagline: ${kit.tagline || ''}`,
    `short description: ${(kit.descriptionShort || '').slice(0, 160)}`,
    `long description: ${(kit.descriptionLong || kit.descriptionMedium || '').slice(0, 400)}`,
    `keywords: ${(kit.category?.keywords || []).join(', ')}`,
    `category: ${kit.category?.primary || kit.categories?.[0] || ''}`,
  ].filter(l => !/:\s*$/.test(l)).join('\n');
}

const PROMPT = (dirName, kit, creds, st, history) => `You are controlling a web browser like a careful human. Complete a business-directory submission on "${dirName}" for the company below.

COMPANY DATA (use these exact values — never invent data):
${kitContext(kit, creds)}

CURRENT PAGE:
URL: ${st.url}
TITLE: ${st.title}
VISIBLE TEXT: ${st.text || '(empty)'}
${st.errors?.length ? `ERROR MESSAGES VISIBLE: ${st.errors.join(' | ')}` : ''}
INTERACTIVE ELEMENTS — each is outlined in RED with a NUMBER badge in the screenshot. Refer to elements by number:
${st.els.join('\n') || '(none visible — maybe scroll?)'}
${history ? `\nWHAT YOU ALREADY DID:\n${history}\n` : ''}
HOW TO THINK:
1. READ the page text first — what kind of page is this? What does it want?
2. Login wall / "you need to register"? Complete the signup or sign-in using the signup email + password above. Choice/step modals (e.g. "how will you use X"): pick the option that leads to LISTING/SELLING the business, never buying/hiring.
3. A form in front of you? Fill every relevant field one batch at a time, then click the submit/continue button.
4. Multi-step wizard? Work through it — each of your actions gets a fresh page state.
5. Success/confirmation/"check your email" → verdict done.
6. CAPTCHA → say "captcha" in note (a separate solver handles it — still report it and wait via verdict blocked if it's the only blocker).
7. Anything asking for payment/upgrade/premium/featured → verdict blocked, never pay.

Return ONLY this JSON (no prose):
{"thought":"1-2 sentences: what you see + your reasoning","verdict":"continue|done|blocked","actions":[{"op":"fill|click|select|check|scroll|goto","element":<number from list>,"value":"<text to type — for fill/select only>"}],"note":"short status for the dashboard"}
Rules: max 6 actions per turn; never click pay/checkout/upgrade/pricing/featured controls; "scroll" needs no element; "goto" takes a URL string in value; if nothing useful to do verdict blocked.`;

// Steps the agent actually executed — recorded as a replayable playbook.
export let lastExecuted = [];

const valueKey = (v, kit, creds) =>
  v === creds.signupEmail ? 'email' : v === creds.password ? 'password'
  : (v === creds.username || v === creds.usernameAlt) ? 'username'
  : v === kit.url ? 'url' : v === kit.name ? 'name'
  : v === (kit.contact?.phoneDisplay || kit.contact?.phone) ? 'phone' : null;

async function runActions(page, actions, st, kit, creds) {
  let did = 0;
  for (const a of (actions || []).slice(0, 6)) {
    try {
      if (a.op === 'scroll') { await page.mouse.wheel(0, 700); await page.waitForTimeout(600); did++; continue; }
      if (a.op === 'goto' && /^https?:\/\//.test(a.value || '')) {
        await page.goto(a.value, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => null); did++; continue;
      }
      const idx = +a.element;
      if (!idx) continue;
      const el = await elementAt(page, idx);
      if (!el) continue;
      const sig = st.els?.[idx - 1]?.match(/"([^"]+)"/)?.[1] || st.els?.[idx - 1] || '';
      // never touch payment controls — enforce even if the model suggests it
      const elTxt = (await el.evaluate(n => (n.innerText || n.value || '').trim()).catch(() => '')) || '';
      if (a.op === 'click' && PAY_RE.test(elTxt)) continue;
      if (a.op === 'fill') { await el.fill(String(a.value ?? '')); lastExecuted.push({ op: 'fill', txt: sig, value: a.value, valueKey: valueKey(a.value, kit, creds), url: st.url }); did++; }
      else if (a.op === 'check') { await el.check().catch(() => el.click()); lastExecuted.push({ op: 'check', txt: sig, url: st.url }); did++; }
      else if (a.op === 'select') { await el.selectOption({ label: String(a.value ?? '') }).catch(async () => { const o = await el.$$eval('option', os => os.map(x => x.value)); if (o[1]) await el.selectOption(o[1]); }); lastExecuted.push({ op: 'select', txt: sig, value: a.value, url: st.url }); did++; }
      else if (a.op === 'click') {
        // DOM click first; fall back to clicking the element's center pixels —
        // card divs/overlays routinely swallow el.click()
        await el.click().catch(async () => {
          const m = st.marks?.[idx - 1];
          if (m) await page.mouse.click(m.x + m.w / 2, m.y + m.h / 2).catch(() => {});
        });
        lastExecuted.push({ op: 'click', txt: sig, url: st.url });
        did++;
        await Promise.race([page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => null), page.waitForTimeout(2200)]);
        await dismissOverlays(page);
      }
    } catch { /* element may have re-rendered — next round re-reads the page */ }
  }
  return did;
}

// Drive the page like a human: read → think → act → re-read, up to maxSteps.
// Returns a note string for the entry (or null if nothing was attempted).
export async function agentRepair(page, kit, creds, dirName, maxSteps = 8) {
  if (!agentEnabled()) return null;
  const notes = [];
  const history = [];
  lastExecuted = [];
  let lastKey = '';
  for (let i = 0; i < maxSteps; i++) {
    if (await detectPaywall(page)) return [...notes, 'agent: paywall — stopped'].join(' → ');
    if (await detectCaptcha(page)) {
      const solved = solverConfigured() && await solveCaptcha(page).catch(() => false);
      if (solved) { notes.push('agent: captcha solved'); continue; }
      return [...notes, 'agent: captcha blocking'].join(' → ');
    }
    const st = await pageState(page);
    if (!st || !st.els.length) { notes.push('agent: empty page'); break; }
    await paintMarks(page, st.marks || []);
    const png = await page.screenshot({ type: 'png', fullPage: false }).then(b => b.toString('base64')).catch(() => null);
    await clearMarks(page);
    if (!png) { notes.push('agent: no screenshot'); break; }
    const raw = await askVision(PROMPT(dirName, kit, creds, st, history.slice(-4).join(' ; ')), png).catch(() => null);
    const plan = parseJSON(raw);
    if (!plan) { notes.push('agent: unparseable plan'); break; }
    const key = `${st.url}|${(plan.actions || []).map(a => a.op + a.element).join(',')}`;
    if (key === lastKey) { notes.push('agent: repeating same actions — stopping'); break; }
    lastKey = key;
    const did = await runActions(page, plan.actions, st, kit, creds);
    notes.push(`agent: ${plan.thought?.slice(0, 80) || plan.diagnosis || 'step'}${did ? ` — ${did} act` : ''}`);
    history.push(`${plan.note || plan.thought || ''} (${did} actions)`);
    if (plan.verdict === 'done' || plan.verdict === 'blocked') break;
    if (!did) break;
  }
  return notes.join(' → ') || null;
}
