// captcha.mjs — CAPTCHA solving via CapSolver or 2Captcha.
// Set DL_CAPSOLVER_KEY or DL_2CAPTCHA_KEY env var to enable.
// reCAPTCHA v2, hCaptcha and Cloudflare Turnstile are detected automatically.
// Without a key, runs keep the old behavior: status 'needs-manual'.

const PROVIDER = process.env.DL_CAPSOLVER_KEY ? 'capsolver'
  : process.env.DL_2CAPTCHA_KEY ? '2captcha'
  : process.env.DL_SOLVER_URL ? 'selfhosted' : null;

// Free self-hosted path: point DL_SOLVER_URL at a local solver service.
// Supported backends (pick one):
//  - github.com/hisigma/universal-captcha-solver  POST {url}/solve-auto {url:"..."} -> {token}
//  - github.com/Wawanahayy/captcha-skill          POST {url}/solve-turnstile-style endpoint
async function selfHostedSolve(page, type, sitekey, url, extra = null) {
  const base = process.env.DL_SOLVER_URL.replace(/\/$/, '');
  const res = await fetch(`${base}/solve-auto`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, sitekey, type, ...(extra ? { challenge: extra } : {}) }),
    signal: AbortSignal.timeout(120000),
  }).then(r => r.json()).catch(() => null);
  return res?.token || res?.solution?.token || null;
}

export function solverConfigured() { return PROVIDER !== null; }

async function detectOnPage(page) {
  return page.evaluate(() => {
    const grab = sel => {
      const el = document.querySelector(sel);
      return el ? (el.getAttribute('data-sitekey') || el.getAttribute('sitekey')) : null;
    };
    const iframe = [...document.querySelectorAll('iframe[src]')].map(f => f.src).join(' ');
    let type = null, sitekey = null;
    const altcha = document.querySelector('altcha-widget, .altcha');
    if (altcha) {
      type = 'altcha';
      sitekey = altcha.getAttribute('challengeurl') || altcha.getAttribute('challenge-url') || 'inline';
    }
    else if ((sitekey = grab('.cf-turnstile')) || /challenges\.cloudflare\.com/.test(iframe)) type = 'turnstile';
    else if ((sitekey = grab('.h-captcha')) || /hcaptcha\.com/.test(iframe)) type = 'hcaptcha';
    else if ((sitekey = grab('.g-recaptcha')) || /google\.com\/recaptcha|recaptcha\/api/.test(iframe)) type = 'recaptcha-v2';
    if (type && !sitekey) {
      // recaptcha iframes use ?k=; hcaptcha iframes use ?sitekey= (incl. in #hash)
      const m = iframe.match(/[?&#]k=([0-9A-Za-z_-]{10,})/) || iframe.match(/[?&#]sitekey=([0-9A-Za-z_-]{10,})/);
      sitekey = m?.[1] || null;
    }
    if (type && !sitekey) {
      // any element carrying data-sitekey (lazy/explicit renders)
      sitekey = grab('[data-sitekey]') || null;
    }
    if (!sitekey) {
      // api.js?render=KEY (v3/invisible) or grecaptcha.render({sitekey:'KEY'}) inline
      const scripts = [...document.querySelectorAll('script[src]')].map(s => s.src).join(' ');
      const rm = scripts.match(/recaptcha\/api\.js[^"' ]*[?&]render=([0-9A-Za-z_-]{10,})/)
        || scripts.match(/[?&]render=([0-9A-Za-z_-]{10,})/);
      if (rm) { sitekey = rm[1]; if (!type) type = 'recaptcha-v3'; }
      if (!sitekey) {
        const inline = document.documentElement.innerHTML.match(/sitekey['"\s:=]+['"]([0-9A-Za-z_-]{10,})['"]/)
          || document.documentElement.innerHTML.match(/['"]sitekey['"]\s*:\s*['"]([0-9A-Za-z_-]{10,})['"]/);
        if (inline) sitekey = inline[1];
      }
    }
    return { type, sitekey };
  });
}

async function capSolverRequest(task) {
  const key = process.env.DL_CAPSOLVER_KEY;
  const create = await fetch('https://api.capsolver.com/createTask', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientKey: key, task }),
  }).then(r => r.json());
  if (create.errorId) throw new Error('capsolver: ' + create.errorDescription);
  const taskId = create.taskId;
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 3000));
    const res = await fetch('https://api.capsolver.com/getTaskResult', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientKey: key, taskId }),
    }).then(r => r.json());
    if (res.status === 'ready') return res.solution;
    if (res.errorId) throw new Error('capsolver: ' + res.errorDescription);
  }
  throw new Error('capsolver timeout');
}

async function twoCaptchaRequest(params) {
  const key = process.env.DL_2CAPTCHA_KEY;
  const q = new URLSearchParams({ key, json: '1', ...params });
  const create = await fetch(`https://2captcha.com/in.php?${q}`, { method: 'POST' }).then(r => r.json());
  if (create.status !== 1) throw new Error('2captcha: ' + create.request);
  const id = create.request;
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 4000));
    const res = await fetch(`https://2captcha.com/res.php?key=${key}&action=get&id=${id}&json=1`).then(r => r.json());
    if (res.status === 1) return { token: res.request };
    if (res.request !== 'CAPCHA_NOT_READY') throw new Error('2captcha: ' + res.request);
  }
  throw new Error('2captcha timeout');
}

export async function solveCaptcha(page) {
  if (!PROVIDER) return false;
  let { type, sitekey } = await detectOnPage(page);
  console.log(`[captcha] detected type=${type || 'none'} sitekey=${sitekey ? sitekey.slice(0, 8) + '…' : 'missing'} on ${page.url()}`);
  // Widgets often lazy-render after form interaction — retry a few times
  // for the iframe/sitekey to appear before giving up.
  for (let i = 0; i < 4 && !(type && sitekey); i++) {
    await page.waitForTimeout(2500);
    ({ type, sitekey } = await detectOnPage(page));
    console.log(`[captcha] retry ${i + 1}: type=${type || 'none'} sitekey=${sitekey ? 'found' : 'missing'}`);
  }
  if (!type || !sitekey) return false;
  const url = page.url();

  // ALTCHA is pure SHA-256 proof-of-work — solvable free, no paid provider needed.
  if (type === 'altcha') {
    if (!process.env.DL_SOLVER_URL) return false;
    const challenge = await page.evaluate(async (challengeUrl) => {
      const w = document.querySelector('altcha-widget, .altcha');
      const cu = challengeUrl !== 'inline' ? challengeUrl : w?.getAttribute('challengeurl');
      if (cu) {
        const r = await fetch(new URL(cu, location.href)).catch(() => null);
        return r?.ok ? await r.json().catch(() => null) : null;
      }
      return w?.challenge || null;
    }, sitekey).catch(() => null);
    if (!challenge) return false;
    const token = await selfHostedSolve(page, 'altcha', null, url, challenge);
    if (!token) return false;
    await page.evaluate(t => {
      let input = document.querySelector('input[name="altcha"]');
      if (!input) {
        input = document.createElement('input');
        input.type = 'hidden'; input.name = 'altcha';
        (document.querySelector('altcha-widget, .altcha')?.closest('form') || document.forms[0])?.appendChild(input);
      }
      input.value = t;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      const w = document.querySelector('altcha-widget');
      if (w) { try { w.value = t; } catch {} }
    }, token);
    return true;
  }

  let token;
  if (PROVIDER === 'selfhosted') {
    token = await selfHostedSolve(page, type, sitekey, url);
  } else {
    let solution;
    try {
      if (PROVIDER === 'capsolver') {
        const taskType = { 'recaptcha-v2': 'ReCaptchaV2TaskProxyless', 'recaptcha-v3': 'ReCaptchaV3TaskProxyless', 'hcaptcha': 'HCaptchaTaskProxyless', 'turnstile': 'AntiTurnstileTaskProxyless' }[type];
        if (!taskType) { console.log(`[captcha] no capsolver task for type=${type}`); return false; }
        solution = await capSolverRequest({ type: taskType, websiteURL: url, websiteKey: sitekey });
      } else {
        const params = type === 'recaptcha-v2' ? { method: 'userrecaptcha', googlekey: sitekey, pageurl: url }
          : type === 'recaptcha-v3' ? { method: 'userrecaptcha', version: 'v3', action: 'submit', min_score: '0.3', googlekey: sitekey, pageurl: url }
          : type === 'hcaptcha' ? { method: 'hcaptcha', sitekey, pageurl: url }
          : type === 'turnstile' ? { method: 'turnstile', sitekey, pageurl: url }
          : null;
        if (!params) { console.log(`[captcha] no 2captcha method for type=${type}`); return false; }
        solution = await twoCaptchaRequest(params);
      }
    } catch (e) {
      console.log(`[captcha] solve failed: ${e.message}`);
      return false;
    }
    token = solution?.token || solution?.gRecaptchaResponse;
    console.log(`[captcha] ${PROVIDER} ${token ? 'solved' : 'no token'} (type=${type})`);
  }
  if (!token) return false;
  // inject token into the response textarea + call the widget's callback
  await page.evaluate(t => {
    const sel = ['textarea[name="g-recaptcha-response"]', 'textarea[name="h-captcha-response"]', 'textarea[name="cf-turnstile-response"]', '#g-recaptcha-response'];
    for (const s of sel) {
      const el = document.querySelector(s);
      if (el) { el.value = t; el.style.display = ''; el.dispatchEvent(new Event('input')); }
    }
    if (window.___grecaptcha_cfg?.clients) {
      for (const c of Object.values(window.___grecaptcha_cfg.clients)) {
        const cb = findCb(c); if (cb) { cb(t); break; }
      }
    }
    function findCb(o, d = 0) {
      if (d > 3 || !o || typeof o !== 'object') return null;
      for (const v of Object.values(o)) {
        if (typeof v === 'function') return v;
        if (typeof v === 'object') { const f = findCb(v, d + 1); if (f) return f; }
      }
      return null;
    }
  }, token);
  return true;
}
