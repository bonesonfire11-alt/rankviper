// src/agent.mjs — the "human" fallback. When the heuristic filler leaves a
// submission unclear/error/no-form, take a screenshot + DOM summary, ask a
// vision model what a human would do, then execute its plan: fill the right
// fields, dismiss objections, click the right control.
// Requires an LLM key (see llm.mjs). Without one, agentEnabled() is false and
// nothing changes — the old classification still applies.
import { askVision, parseJSON, llmConfigured } from './llm.mjs';
import { detectPaywall, detectCaptcha } from './fill.mjs';

export const agentEnabled = () => llmConfigured() && process.env.DL_AGENT !== '0';

// Compact DOM summary so the model sees structure, not just pixels.
async function domSummary(page) {
  return page.evaluate(() => {
    const bits = [];
    document.querySelectorAll('input:not([type=hidden]), textarea, select, button, [role=button]').forEach(n => {
      if (n.offsetParent === null) return; // invisible
      const label = n.closest('label')?.innerText
        || (n.id && document.querySelector(`label[for="${CSS.escape(n.id)}"]`)?.innerText)
        || n.getAttribute('aria-label') || n.placeholder || n.name || n.id || '';
      const tag = n.tagName.toLowerCase();
      const t = n.type ? `:${n.type}` : '';
      const v = (n.value || '').slice(0, 40);
      const txt = (n.innerText || '').trim().slice(0, 40);
      bits.push(`${tag}${t} "${(label || txt).slice(0, 50)}"${v ? ` = "${v}"` : ''}`);
    });
    const errText = [...document.querySelectorAll('.error, .alert, [role=alert], .invalid-feedback, .field-error, .help-block')]
      .map(n => n.innerText.trim()).filter(Boolean).slice(0, 6);
    return { fields: bits.slice(0, 60), errors: errText };
  }).catch(() => ({ fields: [], errors: [] }));
}

const PAY_RE = /pay|checkout|purchase|buy|cart|upgrade|premium|billing|paypal|stripe|donate|subscribe/i;

async function findByLabel(page, label) {
  // exact → fuzzy: label text, placeholder, aria, name/id
  const els = await page.$$('input:not([type=hidden]), textarea, select, button, [role=button], a');
  let best = null, bestScore = 0;
  const want = (label || '').toLowerCase().trim();
  if (!want) return null;
  for (const el of els) {
    if (!(await el.isVisible().catch(() => false))) continue;
    const sig = (await el.evaluate(n => [
      n.name, n.id, n.placeholder, n.getAttribute('aria-label'), n.innerText, n.value,
      n.closest('label')?.innerText,
      n.id && document.querySelector(`label[for="${CSS.escape(n.id)}"]`)?.innerText,
      n.closest('td')?.previousElementSibling?.innerText,
    ].filter(Boolean).join(' | ').toLowerCase()).catch(() => '')) || '';
    let score = 0;
    if (sig.includes(want)) score = want.length * 2;
    else {
      const words = want.split(/\s+/).filter(w => w.length > 2);
      score = words.filter(w => sig.includes(w)).length;
      if (words.length && score < Math.ceil(words.length * 0.6)) score = 0;
    }
    if (score > bestScore) { best = el; bestScore = score; }
  }
  return best;
}

const VALS = {
  name: k => k.name, business: k => k.name, company: k => k.name, title: k => k.listingTitle || k.name,
  url: k => k.url, website: k => k.url, link: k => k.url, domain: k => k.domain,
  email: (k, c) => c?.signupEmail || k.contact?.email,
  phone: k => k.contact?.phoneDisplay || k.contact?.phone || '',
  tagline: k => k.tagline, headline: k => k.tagline, slogan: k => k.tagline,
  description: k => k.descriptionLong || k.descriptionMedium || k.descriptionShort,
  short: k => k.descriptionShort || k.tagline,
  keywords: k => (k.category?.keywords || []).join(', '), tags: k => (k.category?.keywords || []).join(', '),
  category: k => k.category?.primary || k.categories?.[0] || '',
  city: k => k.contact?.city, state: k => k.contact?.stateName || k.contact?.state,
  zip: k => k.contact?.zip, country: k => k.contact?.country,
  password: (k, c) => c?.password,
  founded: k => k.founded,
};
function resolveValue(spec, kit, creds) {
  if (!spec) return '';
  if (typeof spec === 'string' && spec.startsWith('=')) return spec.slice(1); // literal "=Acme Inc"
  const key = String(spec).toLowerCase().replace(/[^a-z]/g, '');
  for (const [k, fn] of Object.entries(VALS)) {
    if (key.includes(k)) return typeof fn === 'function' ? fn(kit, creds) : '';
  }
  return spec; // model may have returned a literal value
}

// One diagnose→fix round. Returns {diagnosis, did, giveUp}.
export async function agentRound(page, kit, creds, dirName) {
  const png = await page.screenshot({ type: 'png', fullPage: false }).then(b => b.toString('base64')).catch(() => null);
  if (!png) return { giveUp: 'no screenshot' };
  const dom = await domSummary(page);
  const prompt = `You are a human completing a business-directory submission on "${dirName}". The automated fill produced an unclear or failed result. Look at the screenshot and DOM summary.

PAGE URL: ${page.url()}
VISIBLE FIELDS/CONTROLS:
${dom.fields.join('\n')}
VISIBLE ERROR MESSAGES: ${dom.errors.join(' | ') || 'none'}

Decide what a careful human would do next. Possible diagnoses: missing_field, validation_error, wrong_page, need_login_or_signup, paywall, captcha, already_submitted, success_just_needs_confirm, dead_end.
Return ONLY JSON:
{"diagnosis":"...","verdict":"fixable|blocked|done","actions":[{"op":"fill|click|check|select","target":"<label or button text>","value":"<kit key like 'description','email','name','url' OR literal starting with '='>"}],"note":"<short>"}
Rules: never invent a payment step; never click anything pay/checkout/upgrade; max 6 actions; if the page is clearly submitted/confirmed, verdict done.`;
  const text = await askVision(prompt, png).catch(() => null);
  const plan = parseJSON(text);
  if (!plan || !Array.isArray(plan.actions)) return { giveUp: 'unparseable plan' };
  if (plan.verdict === 'blocked' || plan.diagnosis === 'paywall' || plan.diagnosis === 'dead_end') {
    return { giveUp: plan.note || plan.diagnosis, diagnosis: plan.diagnosis };
  }
  let did = 0;
  for (const a of plan.actions.slice(0, 6)) {
    const el = await findByLabel(page, a.target);
    if (!el) continue;
    try {
      if (a.op === 'fill') {
        const v = resolveValue(a.value, kit, creds);
        if (!v) continue;
        await el.fill(String(v)); did++;
      } else if (a.op === 'check') {
        await el.check().catch(() => el.click()); did++;
      } else if (a.op === 'select') {
        await el.selectOption({ label: resolveValue(a.value, kit, creds) }).catch(async () => {
          const opts = await el.$$eval('option', os => os.map(o => o.value));
          if (opts[1]) await el.selectOption(opts[1]);
        }); did++;
      } else if (a.op === 'click') {
        const txt = await el.evaluate(n => (n.innerText || n.value || '')).catch(() => '');
        if (PAY_RE.test(txt)) continue;
        await el.click(); did++;
        await page.waitForTimeout(2500);
      }
    } catch { /* keep trying other actions */ }
  }
  return { diagnosis: plan.diagnosis, did, note: plan.note };
}

// Retry loop: up to 2 rounds of diagnose→fix, re-checking blockers each time.
// Returns a note string for the entry (or null if nothing was attempted).
export async function agentRepair(page, kit, creds, dirName, maxRounds = 2) {
  if (!agentEnabled()) return null;
  const notes = [];
  for (let i = 0; i < maxRounds; i++) {
    if (await detectPaywall(page)) return 'agent: paywall detected — stopped';
    if (await detectCaptcha(page)) return 'agent: captcha still blocking';
    const r = await agentRound(page, kit, creds, dirName).catch(e => ({ giveUp: String(e).slice(0, 120) }));
    if (r.giveUp) { notes.push(`agent: ${r.giveUp}`); break; }
    notes.push(`agent: ${r.diagnosis}${r.did ? `, ${r.did} action(s)` : ''}`);
    if (!r.did) break;
  }
  return notes.join(' → ') || null;
}
