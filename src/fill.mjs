// Heuristic form filler: maps form fields to listing-kit values by
// name/id/placeholder/label signature. No LLM needed for boilerplate forms.

// Identity/contact rules — evaluated FIRST for text <input>s.
const CORE_RULES = [
  { keys: ['confirm.*e-?mail|e-?mail.*confirm|repeat.*e-?mail|verify.*e-?mail'], value: (k, ctx) => ctx.signupEmail },
  { keys: ['e-?mail'], value: (k, ctx) => ctx.signupEmail },
  { keys: ['site.*title|listing.*title|\\btitle\\b'], value: k => k.listingTitle || k.name },
  { keys: ['site.*title|product.*name|business.*name|company.*name|website.*name|name.*site|listing.*name|tool.*name|brand.*name|app.*name|startup.*name|store.*name|your.*name|full.*name|contact.*name|\\bname\\b'], value: k => k.name },
  { keys: ['website|site.*url|web.*url|web.*site|homepage|\\burl\\b|product.*url|company.*url|domain|store.*url|\\blink\\b'], value: k => k.url },
  { keys: ['first.*name|fname|given'], value: k => k.contact?.firstName },
  { keys: ['last.*name|lname|surname|family'], value: k => k.contact?.lastName },
  { keys: ['phone|tel|mobile|contact.*number|whatsapp|fax'], value: (k, ctx, sig) => phoneValue(k, sig) },
  { keys: ['address|street'], value: k => k.contact?.address1 },
  { keys: ['city|town'], value: k => k.contact?.city },
  { keys: ['state|province|region'], value: k => k.contact?.stateName },
  { keys: ['zip|postal|postcode'], value: k => k.contact?.zip },
  { keys: ['country'], value: k => k.contact?.country },
  { keys: ['pass(word)?|pwd'], value: (k, ctx) => ctx.password },
  { keys: ['user.*name|login|screen.*name|handle'], value: (k, ctx) => ctx.username || (k.name || '').toLowerCase().replace(/[^a-z0-9]/g, '') },
  { keys: ['founded|year.*(estab|found)|estab'], value: k => k.founded },
  { keys: ['linkedin'], value: k => k.socials?.linkedin },
  { keys: ['facebook|fb.com'], value: k => k.socials?.facebook },
  { keys: ['twitter|^x$|x.com'], value: k => k.socials?.twitter || '' },
  { keys: ['youtube'], value: k => k.socials?.youtube },
  { keys: ['instagram'], value: '' },
  { keys: ['captcha|verify.*human|security.*code'], value: 'CAPTCHA_DETECTED' },
];

// Description-ish rules — evaluated FIRST for <textarea>s, LAST for inputs.
const DESC_RULES = [
  { keys: ['long.*desc|full.*desc|detailed|about|overview|description|desc|summary|bio|profile|message|comments|details|intro'], value: k => pickDesc(k) },
  { keys: ['tagline|slogan|headline|short.*(desc|pitch)|one.*liner|elevator'], value: k => k.tagline },
  { keys: ['keyword|\\btags?\\b'], value: k => (k.category?.keywords || []).join(', ') },
];

// Many directories reject descriptions containing URLs or email addresses.
function sanitize(text) {
  return (text || '')
    .replace(/\S+@\S+\.\S+/g, '')
    .replace(/https?:\/\/\S+|www\.\S+/gi, '')
    .replace(/  +/g, ' ')
    .replace(/ ?[.;,:] ?\./g, '.')
    .trim();
}

// Phone fields: a separate "country/dial code" input gets the digits-only
// dial code; a combined field gets digits-only (validators reject "+", spaces
// and dashes). National part is the last 10 digits.
function phoneValue(kit, sig) {
  const disp = kit.contact?.phoneDisplay || kit.contact?.phone || '';
  const digits = disp.replace(/\D/g, '');
  if (!digits) return '';
  const s = (sig || '').toLowerCase();
  const nat = digits.slice(-10);
  const dial = digits.slice(0, digits.length - nat.length) || '1';
  if (/dial|country.*code|phone.*code|prefix|\bcode\b|area.*code|\bIDD\b|\bISD\b/.test(s)) return dial;
  return digits;
}

// Dial code for country-code <select>s — matched against option text/values.
function dialCode(kit) {
  const digits = (kit.contact?.phoneDisplay || kit.contact?.phone || '').replace(/\D/g, '');
  const nat = digits.slice(-10);
  return digits.slice(0, digits.length - nat.length) || '1';
}

function pickDesc(kit) {
  return sanitize(kit.descriptionLong) || sanitize(kit.descriptionMedium) || sanitize(kit.descriptionShort);
}

async function signatureFor(page, el) {
  return page.evaluate(node => {
    const bits = [
      node.name, node.id, node.placeholder,
      node.getAttribute('aria-label'), node.getAttribute('data-label'),
      node.getAttribute('title'),
    ];
    // explicit <label for>
    if (node.id) {
      const l = document.querySelector(`label[for="${CSS.escape(node.id)}"]`);
      if (l) bits.push(l.innerText);
    }
    // wrapped in a <label>
    const pl = node.closest('label');
    if (pl) bits.push(pl.innerText);
    // table cell pattern: <td>Label</td><td>input</td>
    const cell = node.closest('td');
    if (cell) {
      const prev = cell.previousElementSibling;
      if (prev && !prev.querySelector('input,textarea,select')) bits.push(prev.innerText);
    }
    // immediately-preceding sibling (label, span, b, text) in the same row
    let sib = node.previousElementSibling;
    if (sib && /^(label|span|b|strong|div|p)$/i.test(sib.tagName) && !sib.querySelector('input,textarea,select')) {
      bits.push(sib.innerText);
    }
    // small direct parent (a row container), only if it holds exactly one label
    const wrap = node.closest('p, .field, .form-group, .form-field, li');
    if (wrap) {
      const labs = wrap.querySelectorAll('label, .label, legend');
      if (labs.length === 1) bits.push(labs[0].innerText);
      // or leading text of the wrap itself
      const txt = wrap.innerText?.trim().split('\n')[0];
      if (txt && txt.length < 80) bits.push(txt);
    }
    return bits.filter(Boolean).join(' | ').slice(0, 300);
  }, el);
}

function matchRule(sig, isTextarea) {
  const s = sig.toLowerCase();
  const order = isTextarea ? [...DESC_RULES, ...CORE_RULES] : [...CORE_RULES, ...DESC_RULES];
  for (const r of order) {
    if (r.keys.some(k => new RegExp(k, 'i').test(s))) return r;
  }
  return null;
}

export async function detectCaptcha(page) {
  return page.evaluate(() => {
    const html = document.documentElement.innerHTML;
    if (/g-recaptcha|h-captcha|cf-turnstile|hcaptcha\.com|recaptcha/i.test(html)) {
      // only counts if visible
      const el = document.querySelector('.g-recaptcha, .h-captcha, .cf-turnstile, iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare"]');
      return !!el;
    }
    return false;
  });
}

export async function detectBotWall(page) {
  const title = (await page.title().catch(() => '')).toLowerCase();
  const url = page.url().toLowerCase();
  if (/just a moment|attention required|are you a robot|verify you are|checking your browser|cloudflare|access denied|blocked/i.test(title)) return true;
  if (/norobots|\/challenge|bot-check|human-verification/.test(url)) return true;
  const bodyStart = await page.evaluate(() => (document.body?.innerText || '').slice(0, 1500).toLowerCase()).catch(() => '');
  return /verify you are (a )?human|checking your browser|confirm you.?re human|robot check|unusual traffic/i.test(bodyStart);
}

// Fills visible fields on the current page. Returns { filled, captcha, unmatched }.
export async function fillForm(page, kit, ctx) {
  const result = { filled: [], captcha: false, unmatched: [] };

  // text-like inputs
  const inputs = await page.$$('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea');
  for (const el of inputs) {
    if (!(await el.isVisible().catch(() => false))) continue;
    const sig = await signatureFor(page, el);
    const tagName = await el.evaluate(n => n.tagName.toLowerCase());
    const rule = matchRule(sig, tagName === 'textarea');
    if (!rule) { if (sig.trim()) result.unmatched.push(sig.slice(0, 80)); continue; }
    const val = typeof rule.value === 'function' ? rule.value(kit, ctx, sig) : rule.value;
    if (val === 'CAPTCHA_DETECTED') { result.captcha = true; continue; }
    if (!val) continue;
    const existing = (await el.inputValue().catch(() => '')).trim();
    // skip real prefilled values, but treat empty shells as empty
    if (existing && !/^https?:\/\/?$/i.test(existing) && !/^www\.?$/i.test(existing)) continue;
    if (tagName === 'textarea') {
      // prefer description that fits maxlength
      const max = await el.evaluate(n => n.getAttribute('maxlength'));
      let v = val;
      if (max && v.length > +max) v = [kit.descriptionMedium, kit.descriptionShort, kit.tagline].find(d => d && d.length <= +max) || v.slice(0, +max);
      await el.fill(v);
    } else {
      await el.fill(String(val));
    }
    result.filled.push(sig.slice(0, 60));
  }

  // file inputs
  const files = await page.$$('input[type=file]');
  for (const el of files) {
    if (!(await el.isVisible().catch(() => true))) continue;
    const sig = (await signatureFor(page, el)).toLowerCase();
    let file = null;
    if (/logo|icon|avatar|thumb/.test(sig)) file = kit.assets?.logo;
    else if (/screen|image|photo|banner|cover/.test(sig)) file = kit.assets?.screenshot1280x800 || kit.assets?.logo;
    else file = kit.assets?.logo;
    if (file) await el.setInputFiles(file).then(() => result.filled.push(`file:${sig.slice(0, 40)}`)).catch(() => {});
  }

  // selects
  const selects = await page.$$('select');
  for (const el of selects) {
    if (!(await el.isVisible().catch(() => false))) continue;
    const sig = await signatureFor(page, el);
    const opts = await el.$$eval('option', os => os.map(o => ({ v: o.value, t: o.innerText.trim() })));
    const s = sig.toLowerCase();
    let wanted;
    // country-code / dial selects (before generic "country") — options look
    // like "+1 United States", "US +1", "(+44)". Match the dial digits first.
    if (/dial|phone.*(code|prefix)|country.*code|code.*(phone|dial)|calling code/.test(s)) {
      const dc = dialCode(kit);
      const hit2 = opts.find(o => new RegExp(`\\+?\\(?\\b${dc}\\b\\)?`).test(o.t) || o.v.replace(/\D/g, '') === dc)
        || opts.find(o => kit.contact?.country && o.t.toLowerCase().includes(kit.contact.country.toLowerCase()));
      if (hit2) {
        await el.selectOption(hit2.v).then(() => result.filled.push(`select:${sig.slice(0, 40)}=${hit2.t.slice(0, 30)}`)).catch(() => {});
      }
      continue;
    }
    if (/country|nation/.test(s)) wanted = [kit.contact?.country, kit.contact?.countryCode, 'usa', 'us', 'united states'].filter(Boolean);
    else if (/state|province|region/.test(s)) wanted = [kit.contact?.stateName, kit.contact?.state];
    else wanted = [...(kit.category?.keywords || []), kit.category?.primary, kit.category?.secondary].filter(Boolean);
    const hit = opts.find(o => wanted.some(w => w && (o.t.toLowerCase().includes(w.toLowerCase()) || o.v.toLowerCase() === w.toLowerCase())));
    if (hit) {
      await el.selectOption(hit.v).then(() => result.filled.push(`select:${sig.slice(0, 40)}=${hit.t.slice(0, 30)}`)).catch(() => {});
    }
  }

  // agreement checkboxes
  const checks = await page.$$('input[type=checkbox]');
  for (const el of checks) {
    if (!(await el.isVisible().catch(() => false))) continue;
    const sig = (await signatureFor(page, el)).toLowerCase();
    if (/terms|agree|accept|privacy|consent|rules|conditions|policy|not.*robot|over 18|age/.test(sig)) {
      if (!(await el.isChecked().catch(() => false))) await el.check().then(() => result.filled.push(`check:${sig.slice(0, 40)}`)).catch(() => {});
    }
  }

  if (await detectCaptcha(page)) result.captcha = true;
  return result;
}

// Dismiss cookie/consent overlays that cover forms.
export async function dismissOverlays(page) {
  try {
  const ACCEPT = /accept (all|cookies)|accept|agree|got it|ok|consent|allow all|continue without/i;
  const btns = await page.$$('[id*=cookie] button, [class*=cookie] button, [id*=consent] button, [class*=consent] button, [class*=gdpr] button, button, a.button');
  for (const el of btns) {
    try {
      if (!(await el.isVisible())) continue;
      const txt = ((await el.innerText()) || '').trim();
      if (txt.length > 40 || !ACCEPT.test(txt)) continue;
      // only click if inside a known overlay-ish container
      const inOverlay = await el.evaluate(n => !!n.closest('[id*=cookie],[class*=cookie],[id*=consent],[class*=consent],[class*=gdpr],[role=dialog],[class*=modal],[class*=banner]'));
      if (inOverlay) await el.click().catch(() => {});
    } catch { /* keep going */ }
  }
  } catch { /* page navigated mid-scan — nothing to dismiss */ }
}

const PAY_RE = /pay|checkout|check ?out|purchase|buy|cart|order now|upgrade|premium|billing|paypal|stripe|proceed|donate|subscribe/i;

// After filling, find and click a plausible submit control — only inside forms
// or clearly tied to the form. NEVER clicks payment/checkout controls.
export async function submitForm(page) {
  const candidates = await page.$$(
    'form button[type=submit], form input[type=submit], form button:not([type]), button[type=submit], input[type=submit]'
  );
  const SUBMIT_RE = /submit|send|add|save|register|sign ?up|create|list|publish|post|continue|next|get started|join|claim/i;
  for (const el of candidates) {
    if (!(await el.isVisible().catch(() => false))) continue;
    const txt = await el.evaluate(n => (n.innerText || n.value || n.getAttribute('aria-label') || '').trim());
    if (PAY_RE.test(txt)) continue;
    if (SUBMIT_RE.test(txt)) {
      await el.click().catch(() => {});
      return txt;
    }
  }
  // single-input pages (e.g. "paste URL, click Add Website"): a button sitting
  // next to the only visible text input, outside any <form>
  const visibleInputs = await page.$$('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio]):not([type=file])');
  const visCount = (await Promise.all(visibleInputs.map(i => i.isVisible().catch(() => false)))).filter(Boolean).length;
  if (visCount <= 3) {
    const loose = await page.$$('button, [role=button]');
    for (const el of loose) {
      if (!(await el.isVisible().catch(() => false))) continue;
      const txt = await el.evaluate(n => (n.innerText || '').trim());
      if (txt && txt.length < 40 && SUBMIT_RE.test(txt) && !PAY_RE.test(txt)) {
        await el.click().catch(() => {});
        return txt;
      }
    }
  }
  return null;
}

// Is the current page asking for payment / showing a cart?
export async function detectPaywall(page) {
  return page.evaluate(() => {
    const t = (document.body?.innerText || '').toLowerCase();
    return /shopping cart|proceed to checkout|order summary|pay with paypal|enter (your )?card|credit card|payment method|billing details|total:\s*\$\d|subtotal/i.test(t)
      && /\$\s?\d|\bpaypal\b|\bstripe\b|\bcard\b/i.test(t);
  });
}

// If the page is a login form, switch to its register/sign-up tab or link.
export async function maybeSwitchToRegister(page) {
  const hasPassword = await page.$('input[type=password]');
  if (!hasPassword) return false;
  const loginish = /log ?in|sign ?in/i.test(page.url()) ||
    await page.evaluate(() => /log ?in|sign ?in/i.test(document.title || ''));
  const REG_RE = /^(sign ?up|register|create (an? )?account|join|new (user|account|member)|get started|become a member)/i;
  const els = await page.$$('a, button, [role=tab], [role=button]');
  for (const el of els) {
    if (!(await el.isVisible().catch(() => false))) continue;
    const txt = await el.evaluate(n => (n.innerText || n.value || '').trim()).catch(() => '');
    if (txt && txt.length < 40 && REG_RE.test(txt) && !PAY_RE.test(txt)) {
      if (!loginish || /register|sign ?up|create|join|new/i.test(txt)) {
        await el.click().catch(() => {});
        await page.waitForTimeout(1500);
        return true;
      }
    }
  }
  return false;
}

// Prefer "free" listing options on radios and plan-choice links.
export async function preferFreeOptions(page) {
  const radios = await page.$$('input[type=radio]');
  for (const el of radios) {
    const sig = (await el.evaluate(n => {
      const l = n.closest('label');
      const forL = n.id && document.querySelector(`label[for="${CSS.escape(n.id)}"]`);
      return [n.value, l?.innerText, forL?.innerText].filter(Boolean).join(' ');
    })).toLowerCase();
    if (/free|basic|standard|no cost|complimentary|regular listing/i.test(sig) && !/express|premium|paid|featured|pro\b/i.test(sig)) {
      await el.check().catch(() => {});
    }
  }
}
