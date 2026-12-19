import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';

chromium.use(StealthPlugin());
import { ROOT, loadKit, saveEntry, credsFor, loadJSON } from './state.mjs';
import { findSubmitLink } from './discover.mjs';
import { fillForm, submitForm, detectCaptcha, detectBotWall, dismissOverlays, detectPaywall, preferFreeOptions, maybeSwitchToRegister } from './fill.mjs';
import { solveCaptcha, solverConfigured } from './captcha.mjs';
import { agentJourney, agentEnabled, lastExecuted } from './agent.mjs';
import { playbookFor, savePlaybook, replayPlaybook } from './memory.mjs';
import { findOtpCode, inboxConfigured, findConfirmationLinks, linksForDomain } from './inbox.mjs';
import { listingCandidate } from './listing.mjs';

const SUCCESS_RE = /thank you|success|submitted|received|pending|in review|under review|check your (e-?mail|inbox)|approval|has been (added|submitted|received)|complete/i;
const REVIEW_RE = /under review|pending (review|approval|moderation)|awaiting (approval|moderation|review)|in (the )?queue|moderation|will be (reviewed|published|approved)/i;
const EMAIL_RE = /check your (e-?mail|inbox)|verification (e-?mail|link)|confirm your (e-?mail|account)|activation (link|e-?mail)|sent (you |to )?an? e-?mail/i;
const ERROR_RE = /please (enter|fill|complete|provide|check|correct)|required|invalid|error|incorrect|missing|failed|try again|empty/i;
// Site already carries our listing — terminal, not a failure.
const DUP_RE = /already (listed|submitted|registered|in our (directory|database|index))|duplicate (listing|submission|entry|domain)|this (website|url|site|domain) (has been |is )?already|domain already exists|link already exists|url.{0,20}already (exists|submitted)/i;
// "username is taken" — retryable with a fresh handle.
const USERNAME_TAKEN_RE = /(user ?name|handle|screen ?name|display ?name|\blogin\b).{0,50}(taken|in use|already (exists|used|registered|taken)|not available|unavailable)/i;
// "this email is already registered" — account exists (retry, prior run, or
// another signup) → switch to the login flow instead of failing.
const EMAIL_EXISTS_RE = /(e-?mail|account|user).{0,50}(already (registered|exists|in use|taken)|is registered|in use)|already have an account|account already exists|email address is (already )?in use/i;

// Sign in on the current site with the deterministic creds — either by
// following a "log in / already registered" link, or the page's own form.
async function trySiteLogin(page, creds) {
  const link = await page.evaluate(() => {
    for (const a of document.querySelectorAll('a[href]')) {
      const t = (a.innerText + ' ' + a.href).toLowerCase();
      if (/(log ?in|sign ?in|already (have|registered)|my account|member login)/.test(t) && !/sign ?up|register/.test(t)) return a.href;
    }
    return null;
  });
  if (link) {
    await page.goto(link, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => null);
    await dismissOverlays(page);
    await page.waitForTimeout(800);
  }
  const fill = await fillForm(page, {}, creds); // email + password rules read ctx
  if (!fill.filled.length) return false;
  const btn = await submitForm(page);
  if (!btn) return false;
  await Promise.race([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => null),
    page.waitForTimeout(4000),
  ]);
  await dismissOverlays(page);
  const t = (await pageText(page)).toLowerCase();
  return /log ?out|sign ?out|my account|dashboard|add (a )?(site|listing|business)|submit (a )?(site|listing)/i.test(t);
}
const PROVIDER_NOTE = 'auto-solved';
const PAY_RE = /pay|checkout|purchase|buy|cart|upgrade|premium|billing|paypal|stripe|donate|subscribe|pricing/i;

// phrases present in postText that were NOT in preText (avoids matching the
// "Submit your site" copy that was already on the form page)
function newMatches(preText, postText, re) {
  const pre = preText.toLowerCase();
  const post = postText.match(re);
  if (!post) return false;
  return post.some(m => typeof m === 'string' && !pre.includes(m.toLowerCase()));
}

async function shot(page, runDir, name, dirName) {
  const safe = (dirName || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const p = path.join(runDir, `${safe ? safe + '-' : ''}${name}.png`);
  await page.screenshot({ path: p, fullPage: false }).catch(() => {});
  return path.relative(ROOT, p);
}

async function pageText(page) {
  return page.evaluate(() => document.body?.innerText?.slice(0, 8000) || '').catch(() => '');
}

// If the page shows an empty "enter the code we emailed you" input, poll the
// signup inbox for a fresh numeric code, fill it, and click submit.
// Returns the code used, or null when there's no OTP step.
async function handleOtp(page, creds) {
  if (!inboxConfigured()) return null;
  const otpEl = await page.evaluateHandle(() => {
    for (const el of document.querySelectorAll('input:not([type=hidden])')) {
      if (!el.offsetParent || el.value) continue;
      const sig = [el.name, el.id, el.placeholder, el.getAttribute('aria-label'),
                   el.closest('label')?.innerText].filter(Boolean).join(' ').toLowerCase();
      if (/\b(code|otp|verification|verif|token|pin)\b/.test(sig) && !/e-?mail/.test(sig)) return el;
    }
    // also: a short numeric-only input on a page mentioning "code"
    const txt = (document.body?.innerText || '').toLowerCase();
    if (!/code|verification/.test(txt)) return null;
    for (const el of document.querySelectorAll('input[inputmode=numeric], input[maxlength="4"], input[maxlength="5"], input[maxlength="6"], input[maxlength="8"]')) {
      if (el.offsetParent && !el.value) return el;
    }
    return null;
  });
  const el = otpEl?.asElement?.();
  if (!el) return null;
  // give the mail a moment to land, then poll up to ~40s
  for (let i = 0; i < 4; i++) {
    const mail = await findOtpCode(creds.signupEmail, { minutes: 15 }).catch(() => null);
    if (mail?.code) {
      await el.fill(mail.code).catch(() => {});
      const btn = await submitForm(page);
      return btn ? `${mail.code} via ${btn}` : mail.code;
    }
    await page.waitForTimeout(10000);
  }
  return null;
}

// Click a control by its visible text — cards, list items and divs included,
// since modern signup modals often aren't <button>/<a>.
async function clickByText(page, re, { maxLen = 60 } = {}) {
  const els = await page.$$('a, button, [role=button], [role=tab], [role=option], li, div, span, label');
  for (const el of els) {
    if (!(await el.isVisible().catch(() => false))) continue;
    const txt = (await el.evaluate(n => (n.innerText || n.value || '').trim()).catch(() => '')) || '';
    if (!txt || txt.length > maxLen || PAY_RE.test(txt)) continue;
    if (!re.test(txt)) continue;
    // skip big containers — prefer leaf-ish clickables
    const leaf = await el.evaluate(n => n.children.length <= 4 || /^(a|button|li|label|span)$/i.test(n.tagName)).catch(() => false);
    if (!leaf) continue;
    await el.click().catch(() => null);
    return txt;
  }
  return null;
}

const GATE_RE = /(need|must|please|required|have) to (log ?in|sign ?in|register|sign ?up|create an? account|join|be a member)|only registered|members? (can|must)|sign ?in to (submit|add|list|post|continue)|register(ing)? (first|to submit|before)|create an? account to|you need to register|log ?in to submit/i;

// Registration-gated flows: choice modals (Clutch-style "get listed"),
// "you need to register" banners, login walls. Resolve the gate — click the
// right option/link so the form loop can continue on whatever page lands.
async function handleGate(page) {
  const text = (await pageText(page)).toLowerCase();
  const url = page.url().toLowerCase();
  const loginish = /log ?in|sign ?in|login|\/auth|\/session/.test(url);
  const gateMsg = GATE_RE.test(text);
  const choice = /hire a (business|partner)|get listed|how will you|what brings you|choose (an? )?(option|plan)|i want to (list|sell|submit)/i.test(text);
  if (!loginish && !gateMsg && !choice) return false;

  // 1. choice modal — pick the "list/submit/sell" path over "hire/buy"
  if (choice) {
    const picked = await clickByText(page, /get listed|list (your|my|a)? ?(business|site|product|company|services)?|sell (your|my)|submit (a )?(product|site|listing|business)|i want to (sell|list|submit)/i);
    if (picked) {
      await page.waitForTimeout(1200);
      await clickByText(page, /^(continue|next|proceed|get started)/i);
      await Promise.race([page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => null), page.waitForTimeout(2500)]);
      await dismissOverlays(page);
      return true;
    }
  }
  // 2. navigate to the registration/signup form
  if (!/register|sign ?up|join|create/.test(url)) {
    const reg = await clickByText(page, /^(register|sign ?up|create (an? )?account|join( now)?|get started|new (user|account|member)|become a member)/i);
    if (reg) {
      await Promise.race([page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 8000 }).catch(() => null), page.waitForTimeout(2500)]);
      await dismissOverlays(page);
    }
  }
  return true;
}

const ACCOUNT_PAGE_RE = /register|sign-?up|signup|log-?in|sign-?in|join|account|auth/i;
const JOURNEY_STATUS = {
  submitted: 'submitted', pending_review: 'pending_review', already_listed: 'already-listed',
  awaiting_email: 'awaiting-email', paywall: 'paid-wall', no_free_listing: 'no-submit-found',
  bot_wall: 'blocked', needs_info: 'needs-manual', captcha: 'needs-manual', phone_verification: 'needs-manual', social_login_only: 'needs-manual',
};
// Apply the agent's outcome to the entry. Success statuses only come from
// outcomes the agent proved with text quoted from the page.
function applyJourney(entry, j, prior) {
  if (!j) return;
  entry.agentOutcome = j.outcome;
  entry.agentTrace = j.trace;
  const note = (j.note || '').replace(/^agent:s*/i, '').slice(0, 200);
  const mapped = JOURNEY_STATUS[j.outcome];
  if (mapped) {
    entry.status = mapped;
    entry.note = j.evidence ? `${note} — page says: "${j.evidence.slice(0, 120)}"` : `${j.outcome.replace(/_/g, ' ')}: ${note}`;
  } else if (j.emailVerified) {
    entry.status = 'email-confirmed';
    entry.note = `email verified, listing not finished — ${note}`;
  } else {
    // stuck / site_error: never keep an unproven success from the heuristics
    if (['submitted', 'pending_review'].includes(entry.status)) entry.status = 'unclear';
    if (prior === 'awaiting-email') entry.status = 'awaiting-email';
    entry.note = `${entry.note || ''} | agent (${j.steps} steps): ${note}`.slice(0, 480);
  }
  if (j.emailVerified) entry.emailVerified = true;
}

export async function runDirectory(context, dir, kit, siteId, runDir, opts) {
  const page = await context.newPage();
  const entry = { name: dir.name, domain: dir.domain, category: dir.category };
  const started = Date.now();
  // Signed-in session per directory account: reuse it so we never have to
  // pass the site's login page again (often bot-walled) — a person stays
  // logged in too. Cookies only, kept out of git.
  const bare = (dir.domain || '').replace(/^www./, '');
  const sessFile = path.join(ROOT, 'sessions', String(siteId).replace(/[^w-]/g, '_'), `${bare}.json`);
  try {
    const ck = JSON.parse(fs.readFileSync(sessFile, 'utf8'));
    if (ck.length) { await context.addCookies(ck); entry.reusedSession = true; }
  } catch { /* no saved session */ }
  try {
    // 1. land on directory — prefer the probe-verified submit URL when we have one
    const probe = loadJSON('probe-results.json', {})[dir.name];
    const verifiedSubmit = probe?.submitUrl;
    const start = verifiedSubmit || (dir.submitUrl ? `https://${dir.domain}${dir.submitUrl}` : `https://${dir.domain}`);
    await page.goto(start, { waitUntil: 'domcontentloaded', timeout: 30000 });
    // parked/expired domain → the directory is dead, this is terminal
    const pageBits = ((await page.title().catch(() => '')) + ' ' + (await pageText(page).catch(() => '')).slice(0, 1500)).toLowerCase();
    if (/domain (is )?for sale|buy this domain|sedo|afternic|hugedomains|dan\.com|domain parking|this domain has expired|undeveloped\.com|bodis\.com|parkingcrew/.test(pageBits)) {
      entry.status = 'dead';
      entry.note = 'domain is parked/for sale — directory defunct';
      entry.shot = await shot(page, runDir, 'dead', dir.name);
      return entry;
    }
    if (await detectBotWall(page)) {
      entry.status = 'blocked'; entry.note = 'bot protection wall';
      entry.shot = await shot(page, runDir, 'blocked', dir.name);
      return entry;
    }

    // 2. find the submission flow
    await dismissOverlays(page);
    if (await detectBotWall(page)) {
      entry.status = 'blocked'; entry.note = 'bot challenge after landing';
      entry.shot = await shot(page, runDir, 'blocked', dir.name);
      return entry;
    }
    if (!dir.submitUrl && !verifiedSubmit) {
      const link = await findSubmitLink(page);
      if (!link) {
        if (agentEnabled()) {
          const creds0 = credsFor(siteId, dir.name, kit);
          entry.account = { email: creds0.signupEmail };
          const j0 = await agentJourney(page, { kit, creds: creds0, dirName: dir.name, domain: dir.domain, submitUrl: start,
            hint: 'No obvious submit link was detected on this page — look through the header, footer and menus for the way to add a business/site (or to sign up as a business).' }).catch(() => null);
          if (j0 && j0.outcome !== 'stuck' && j0.outcome !== 'site_error') {
            applyJourney(entry, j0);
            entry.finalUrl = page.url();
            entry.shot = await shot(page, runDir, 'after-submit', dir.name);
            return entry;
          }
          if (j0) entry.agentTrace = j0.trace;
        }
        entry.status = 'no-submit-found';
        entry.shot = await shot(page, runDir, 'no-submit', dir.name);
        entry.note = `no submit/add link found on ${page.url()}`;
        return entry;
      }
      entry.submitLink = link.href;
      await page.goto(link.href, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(async () => {
        await page.click(`a[href="${link.href}"]`).catch(() => {});
      });
      await page.waitForLoadState('domcontentloaded').catch(() => {});
    }
    await page.waitForTimeout(1200);
    await dismissOverlays(page);
    entry.landedUrl = page.url();

    // 3. multi-step form loop: fill → submit → reassess (max 6 steps —
    // registration journeys consume steps before the listing form appears)
    const creds = credsFor(siteId, dir.name, kit);
    entry.account = { email: creds.signupEmail };
    // A recorded playbook for this directory? Replay it — free, deterministic.
    // A diverged page just falls through to the normal fill + agent path.
    const playbook = playbookFor(dir.domain);
    if (playbook) {
      const rb = await replayPlaybook(page, playbook, creds, kit).catch(() => 'diverged');
      entry.playbook = rb;
      if (rb !== 'diverged') await dismissOverlays(page);
    }
    let submittedText = null;
    const originalText = await pageText(page); // form page text, for final classification
    const startUrl = page.url();
    let clickedAnything = false;
    let sawError = false;
    let sawDuplicate = false;
    let retriedUsername = false;
    let triedLogin = false;
    let backToSubmit = false;
    const captchaDoneAt = new Set();
    for (let step = 0; step < (opts.agentFirst && agentEnabled() ? 0 : 6); step++) {
      // resolve login/register/choice gates before trying to fill —
      // directory funnels (register → verify → back to submit) eat steps
      const wasGated = await handleGate(page).catch(() => false);
      if (await detectPaywall(page)) {
        entry.status = 'paid-wall';
        entry.note = 'directory pushed a paid listing/checkout — stopped before payment';
        entry.shot = await shot(page, runDir, 'paywall', dir.name);
        return entry;
      }
      await preferFreeOptions(page);
      if (await maybeSwitchToRegister(page)) await dismissOverlays(page);
      const fill = await fillForm(page, kit, creds);
      entry.filled = [...(entry.filled || []), ...fill.filled];
      if (fill.captcha) {
        const capKey = page.url().split('#')[0];
        const solved = captchaDoneAt.has(capKey) || (solverConfigured() && await solveCaptcha(page).catch(() => false));
        if (solved) captchaDoneAt.add(capKey);
        if (!solved) {
          entry.status = 'needs-manual';
          entry.note = 'CAPTCHA present' + (solverConfigured() ? ' (solver failed)' : '');
          entry.shot = await shot(page, runDir, 'captcha', dir.name);
          if (!opts.interactive) return entry;
          console.log(`   ⏸  CAPTCHA on ${dir.name} — solve it in the browser, then press Enter here`);
          await new Promise(r => process.stdin.once('data', r));
        } else {
          entry.captchaSolved = PROVIDER_NOTE;
        }
      }
      const btn = await submitForm(page);
      if (!btn) {
        // gated journey left us on a dashboard/empty page with no submit —
        // go back to the listing form with the new session and continue
        if (wasGated && !backToSubmit && !sawError) {
          backToSubmit = true;
          await page.goto(start, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => null);
          await page.waitForTimeout(1200); await dismissOverlays(page);
          continue;
        }
        break;
      }
      submittedText = btn;
      clickedAnything = true;
      await Promise.race([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => null),
        page.waitForTimeout(4000),
      ]);
      await dismissOverlays(page);
      // OTP step: directory emailed a verification code → read the inbox,
      // extract it, fill, and continue the flow like a human would.
      const otpHandled = await handleOtp(page, creds).catch(() => null);
      if (otpHandled) {
        entry.otpHandled = true;
        await Promise.race([
          page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => null),
          page.waitForTimeout(4000),
        ]);
        await dismissOverlays(page);
      }
      const text = await pageText(page);
      // stop when the page acknowledges the submission or an error appears
      if (newMatches(originalText, text, EMAIL_RE) || newMatches(originalText, text, SUCCESS_RE)) break;
      if (newMatches(originalText, text, DUP_RE)) { sawDuplicate = true; break; }
      // "email already registered" — the account exists (earlier run, resubmit):
      // sign in and continue the flow with the authenticated session.
      if (!triedLogin && EMAIL_EXISTS_RE.test(text)) {
        triedLogin = true;
        const logged = await trySiteLogin(page, creds).catch(() => false);
        if (logged) {
          entry.note = (entry.note ? entry.note + ' ' : '') + 'account existed — signed in, continuing';
          continue;
        }
      }
      if (newMatches(originalText, text, ERROR_RE)) {
        // "username taken" → swap in the unique handle, clear the field, retry
        if (!retriedUsername && USERNAME_TAKEN_RE.test(text) && creds.usernameAlt) {
          retriedUsername = true;
          creds.username = creds.usernameAlt;
          await page.evaluate(() => {
            for (const el of document.querySelectorAll('input:not([type=hidden])')) {
              const sig = [el.name, el.id, el.placeholder, el.getAttribute('aria-label')].filter(Boolean).join(' ').toLowerCase();
              if (/user ?name|handle|screen ?name|display ?name|\blogin\b/.test(sig) && !/pass|e-?mail/.test(sig)) {
                el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true }));
              }
            }
          });
          entry.note = (entry.note ? entry.note + ' ' : '') + 'username taken — retrying unique handle';
          continue;
        }
        sawError = true; break;
      }
    }

    // 4. classify outcome — only trust confirmations that appeared AFTER clicking
    const text = await pageText(page);
    entry.finalUrl = page.url();
    const urlChanged = entry.finalUrl !== startUrl;
    const successUrl = /thank|success|confirm|pending|review|complete/i.test(entry.finalUrl);
    if (newMatches(originalText, text, EMAIL_RE)) {
      entry.status = 'awaiting-email';
      entry.note = 'verification email sent to ' + creds.signupEmail;
    } else if (newMatches(originalText, text, REVIEW_RE)) {
      entry.status = 'pending_review';
      entry.note = 'submission accepted — directory is reviewing it (live URL awaits approval)';
    } else if (newMatches(originalText, text, SUCCESS_RE) || (clickedAnything && urlChanged && successUrl)) {
      entry.status = 'submitted';
      entry.resultUrl = entry.finalUrl;
      entry.note = `submitted via "${submittedText}"`;
    } else if (sawDuplicate || newMatches(originalText, text, DUP_RE)) {
      entry.status = 'already-listed';
      entry.note = 'directory reports this site is already listed — no duplicate submitted';
    } else if (sawError || newMatches(originalText, text, ERROR_RE)) {
      entry.status = 'error-shown';
      entry.note = `clicked "${submittedText}" but the page showed a validation error — probably a field the filler missed`;
    } else if (!entry.filled?.length && !clickedAnything) {
      entry.status = 'no-form';
      entry.note = 'found submit page but no fillable form fields';
    } else {
      entry.status = 'unclear';
      entry.note = `filled ${entry.filled?.length || 0} fields${clickedAnything ? ', clicked "' + submittedText + '"' : ''} — verify manually`;
    }

    // 5. agent journey — a vision model walks the rest like a person:
    // account → email verification → sign-in → listing form → confirmation.
    // It also re-checks heuristic "successes" that are really just an account
    // page (a registration is not a listing).
    let onAccountPage = false;
    try { onAccountPage = ACCOUNT_PAGE_RE.test(new URL(entry.finalUrl).pathname); } catch { /* keep false */ }
    const unproven = ['submitted', 'pending_review'].includes(entry.status) && ((entry.filled?.length || 0) < 2 || onAccountPage);
    if (agentEnabled() && (['unclear', 'error-shown', 'no-form', 'awaiting-email'].includes(entry.status) || unproven)) {
      const prior = entry.status;
      // the heuristics leave the page half-driven — give the agent a clean start
      if (prior !== 'awaiting-email' && !unproven) {
        await page.goto(start, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => null);
        await page.waitForTimeout(1200);
      }
      const hint = prior === 'awaiting-email'
        ? 'The site just asked to verify the email of the new account. Use check_email now, then sign in if asked and COMPLETE THE LISTING SUBMISSION — an account alone is not the goal.'
        : opts.afterConfirm
          ? 'An account for this business ALREADY EXISTS on this site and its email was just verified: SIGN IN (do not register again), then submit the listing.'
          : unproven
            ? 'An account may just have been created here, but no listing has been submitted yet. Continue: verify email / sign in if needed, then submit the listing.'
            : (clickedAnything ? 'An earlier automated attempt may already have created an account here — if signup says the email is taken, sign in with the same credentials instead.' : undefined);
      const j = await agentJourney(page, { kit, creds, dirName: dir.name, domain: dir.domain, submitUrl: start,
        hint: [hint, entry.reusedSession && 'A saved signed-in session for this account was loaded — you may already be logged in (look for a logout/account/dashboard link) before trying to sign in.'].filter(Boolean).join(' ') || undefined }).catch(() => null);
      applyJourney(entry, j, prior);
      entry.finalUrl = page.url();
    }

    // Capture the REAL public listing URL — the deliverable is a visitable
    // profile page on the directory, not the submit/thank-you page we land on.
    if (['submitted','link_posted','live','pending_review','already-listed','email-confirmed'].includes(entry.status)) {
      const hrefs = await page.$$eval('a[href]', els => els.map(e => e.href)).catch(() => []);
      const found = listingCandidate(hrefs, dir.domain, kit.domain, kit.name);
      if (found) {
        entry.listingUrl = found;
        if (!/listing URL/.test(entry.note || '')) entry.note += ' · listing URL found';
      }
    }

    // Verification emails usually land within seconds — poll the inbox in
    // this live session and click the confirm link the moment it arrives,
    // instead of leaving it all to the background confirm pass.
    if (entry.status === 'awaiting-email' && inboxConfigured() && !agentEnabled()) {
      for (let a = 0; a < 3; a++) {
        await page.waitForTimeout(25_000);
        const mails = await findConfirmationLinks(creds.signupEmail, { days: 1 }).catch(() => []);
        const link = linksForDomain(mails, dir.domain)[0];
        if (!link) continue;
        await page.goto(link, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => null);
        await page.waitForTimeout(2000);
        const t = await pageText(page);
        entry.finalUrl = page.url();
        if (/verified|confirmed|activated|success|welcome/i.test(t) || newMatches(originalText, t, SUCCESS_RE)) {
          entry.status = 'email-confirmed';
          entry.note = 'verification email clicked in-session — address confirmed';
        } else {
          entry.status = 'email-confirmed';
          entry.note = 'verification link opened in-session';
        }
        break;
      }
    }

    // Learn: a submission that reached a real outcome becomes a playbook —
    // the next customer replays the winning path deterministically.
    if (['submitted', 'awaiting-email', 'email-confirmed', 'pending_review', 'link_posted', 'live', 'already-listed'].includes(entry.status) && lastExecuted.length >= 2) {
      savePlaybook(dir.domain, lastExecuted);
    }
    // proof shots attach only to real outcomes — a screenshot of an unclear or
    // error page is not evidence. failure states still get a shot on disk for
    // forensics, but it never lands on the submission's shot_path.
    if (['submitted','pending_review','already-listed','email-confirmed','awaiting-email','link_posted','live'].includes(entry.status)) {
      entry.shot = await shot(page, runDir, 'after-submit', dir.name);
    } else {
      await shot(page, runDir, 'debug', dir.name);
    }
  } catch (e) {
    const msg = String(e.message || e);
    // unreachable domain — DNS dead, refused, timed out: terminal, not retryable
    if (/ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_REFUSED|ERR_CONNECTION_TIMED_OUT|ERR_ADDRESS_UNREACHABLE|ERR_SSL_|ERR_ABORTED|ERR_TUNNEL/.test(msg)) {
      entry.status = 'dead';
      entry.note = `site unreachable (${msg.match(/ERR_\w+/)?.[0] || 'network error'}) — directory likely defunct`;
    } else {
      entry.status = 'failed';
      entry.note = String(e.stack || msg).slice(0, 400);
    }
    entry.shot = await shot(page, runDir, 'error', dir.name).catch(() => undefined);
  } finally {
    entry.elapsedSec = Math.round((Date.now() - started) / 1000);
    try {
      const mine = (await context.cookies()).filter(c => { const d = c.domain.replace(/^./, ''); return d === bare || d.endsWith('.' + bare); });
      if (mine.length) { fs.mkdirSync(path.dirname(sessFile), { recursive: true }); fs.writeFileSync(sessFile, JSON.stringify(mine)); }
    } catch { /* best effort */ }
    await page.close().catch(() => {});
    saveEntry(siteId, dir.name, entry);
  }
  return entry;
}

export async function newRunDir(siteId) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dir = path.join(ROOT, 'runs', `${siteId}-${stamp}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export async function launchBrowser(opts = {}) {
  return chromium.launch({
    headless: !opts.headed,
    args: ['--disable-blink-features=AutomationControlled'],
  });
}

export async function newContext(browser, kit) {
  return browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    viewport: { width: 1366, height: 900 },
    locale: 'en-US',
    extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' },
  });
}
