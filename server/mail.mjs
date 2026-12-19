// server/mail.mjs — transactional email via Resend (RESEND_API_KEY env).
// No key → silently skip (dev mode).

const BASE = () => process.env.PUBLIC_BASE_URL || 'http://localhost:4321';

async function send({ to, subject, html }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) return false;
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.RESEND_FROM || 'RankViper <report@rankviper.com>', to: [to], subject, html }),
  });
  return r.ok;
}

const layout = (title, body) => `
  <div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;background:#faf8f3;padding:24px">
    <div style="font-family:Georgia,serif;font-size:20px">Rank<span style="color:#0e4f38;font-style:italic">Viper</span></div>
    <h2 style="font-family:Georgia,serif;font-weight:500;font-size:24px;margin:18px 0 8px">${title}</h2>
    ${body}
    <div style="margin-top:28px;font-size:11px;color:#98a29a">You're getting this because you ran a free check on rankviper.com.</div>
  </div>`;

// internal: mail the operator (OPS_EMAIL env; falls back to the Zoho
// catch-all) — digests, alerts, order notifications. Silent if unset.
export async function sendOps({ subject, html }) {
  const to = process.env.OPS_EMAIL || process.env.DL_SIGNUP_EMAIL;
  if (!to) return false;
  return send({ to, subject, html: layout(subject.replace(/^RankViper — /, ''), html) });
}

export async function sendReportEmail({ email, url, lid, score, grade, auth, issues, summary }) {
  const report = `${BASE()}/r/${lid}`;
  // same summary the homepage shows — headline numbers only. The deep
  // page-by-page detail is the paid $14.99/$24.99 PDF.
  const stat = (n, l, c) => `<td style="text-align:center;padding:8px"><div style="font-size:22px;font-weight:700;color:${c}">${n}</div><div style="font-size:11px;color:#67726a">${l}</div></td>`;
  return send({
    to: email,
    subject: `Your RankViper report — ${url.replace(/^https?:\/\//, '')} scored ${score}/100`,
    html: layout(`Your site scored <b style="color:#0e4f38">${score}/100</b>`, `
      <table style="width:100%;background:#fff;border-radius:8px"><tr>
        ${stat(score + '/100', 'on-page', '#0e4f38')}
        ${stat((auth ?? '—') + (auth != null ? '/100' : ''), 'off-page', '#b3541e')}
        ${summary ? `${stat(summary.pass ?? 0, 'passed', '#0e4f38')}${stat(summary.warn ?? 0, 'warnings', '#b3541e')}${stat(summary.fail ?? 0, 'failed', '#a32d2d')}` : stat(issues, 'items need attention', '#a32d2d')}
      </tr></table>
      <a href="${report}" style="display:inline-block;margin:14px 0;background:#0e4f38;color:#faf8f3;text-decoration:none;padding:12px 24px;border-radius:999px;font-weight:600;font-size:14px">View your report</a>
      <p style="font-size:13px;color:#67726a">Top issues shown inside — the full page-by-page PDF with every fix is $14.99 (whitelabel for agencies $24.99). Want it fixed instead? Starter gets you 50 verified listings ($47.99), Complete fixes the on-page issues too ($197 one-time).</p>`),
  });
}

export async function sendClaimEmail({ email, url }) {
  return send({
    to: email,
    subject: 'Claim your RankViper account',
    html: layout('Finish creating your account', `
      <p style="font-size:14px;color:#3a463f">This email already has RankViper orders. To prove it's you, confirm via this link (expires in 24h):</p>
      <a href="${url}" style="display:inline-block;margin:14px 0;background:#0e4f38;color:#faf8f3;text-decoration:none;padding:12px 24px;border-radius:999px;font-weight:600;font-size:14px">Set my password + sign in</a>
      <p style="font-size:13px;color:#67726a">Didn't ask for this? Ignore it — nothing changes.</p>`),
  });
}

export async function sendResetEmail({ email, url }) {
  return send({
    to: email,
    subject: 'Reset your RankViper password',
    html: layout('Reset your password', `
      <p style="font-size:14px;color:#3a463f">Set a new password for your account (link expires in 1 hour):</p>
      <a href="${url}" style="display:inline-block;margin:14px 0;background:#0e4f38;color:#faf8f3;text-decoration:none;padding:12px 24px;border-radius:999px;font-weight:600;font-size:14px">Reset password</a>
      <p style="font-size:13px;color:#67726a">Didn't ask for this? Ignore it — your password stays the same.</p>`),
  });
}

export async function sendRecoveryEmail({ email, orders }) {
  const rows = orders.map(o =>
    `<li style="margin:8px 0"><a href="${BASE()}/o/${o.public_id}" style="color:#0e4f38;font-weight:600">${o.site_url || 'your site'} — ${o.sku.toUpperCase()}</a> <span style="color:#98a29a;font-size:12px">(order ${o.public_id})</span></li>`).join('');
  return send({
    to: email,
    subject: 'Your RankViper order dashboards',
    html: layout('Your dashboard links', `
      <p style="font-size:14px;color:#3a463f">Here are the live dashboards for every order on this email — keep these links:</p>
      <ul style="padding-left:18px">${rows}</ul>`),
  });
}

// --- welcome: fired the moment a first payment lands — credentials + links
// to the account dashboard and this order's dashboard.
export async function sendWelcomeEmail({ email, name, password, publicId, sku }) {
  const acct = `${BASE()}/account`;
  const dash = `${BASE()}/o/${publicId}`;
  return send({
    to: email,
    subject: `Your RankViper account is ready — order ${publicId}`,
    html: layout(`Welcome${name ? `, <b>${name}</b>` : ''} — you're in`, `
      <p style="font-size:14px;color:#3a463f">Payment received for <b>${sku}</b> — work has started. Your account is ready:</p>
      <div style="background:#fff;border:1px solid #e4e0d5;border-radius:12px;padding:14px 16px;font-size:14px;color:#3a463f">
        <div><b>Sign in:</b> ${email}</div>
        <div><b>Password:</b> <code style="background:#f0ede4;padding:2px 8px;border-radius:6px">${password}</code></div>
      </div>
      <a href="${acct}" style="display:inline-block;margin:14px 0;background:#0e4f38;color:#faf8f3;text-decoration:none;padding:12px 24px;border-radius:999px;font-weight:600;font-size:14px">Open my account</a>
      <a href="${dash}" style="display:inline-block;margin:14px 0 14px 8px;color:#0e4f38;font-weight:600;font-size:14px">Order dashboard →</a>
      <p style="font-size:12px;color:#98a29a">Change your password anytime in Account → Profile &amp; security.</p>`),
  });
}

// --- account-ready note for returning buyers (already have a password) —
// just points at the dashboards, never touches credentials.
export async function sendPaidEmail({ email, name, publicId, sku }) {
  const dash = `${BASE()}/o/${publicId}`;
  return send({
    to: email,
    subject: `RankViper order ${publicId} — payment received`,
    html: layout(`Order <b>${publicId}</b> confirmed`, `
      <p style="font-size:14px;color:#3a463f">Payment received${name ? `, ${name}` : ''} — your <b>${sku}</b> run has started. Watch it live:</p>
      ${dashBtn('Open my dashboard', dash)}
      <p style="font-size:12px;color:#98a29a">All orders live under <a href="${BASE()}/account" style="color:#0e4f38">your account</a> too.</p>`),
  });
}

export async function sendOrderEmail({ email, publicId, sku }) {
  const dash = `${BASE()}/o/${publicId}`;
  const isReport = ['report', 'agreport'].includes(sku);
  return send({
    to: email,
    subject: `RankViper order ${publicId} — ${isReport ? 'your report order' : 'your dashboard'}`,
    html: layout(`Order <b>${publicId}</b> (${sku}) received`, isReport ? `
      <p style="font-size:14px;color:#3a463f">Your full detailed audit is being generated — page-by-page issues, every fix, off-page breakdown. Once payment clears it lands on your dashboard as a downloadable PDF:</p>
      <a href="${dash}" style="display:inline-block;margin:14px 0;background:#0e4f38;color:#faf8f3;text-decoration:none;padding:12px 24px;border-radius:999px;font-weight:600;font-size:14px">My report dashboard</a>
      <p style="font-size:12px;color:#98a29a">Keep this link — your PDF lives here permanently.</p>` : `
      <p style="font-size:14px;color:#3a463f">Your run starts shortly — watch every submission live, with screenshot proof, on your dashboard:</p>
      <a href="${dash}" style="display:inline-block;margin:14px 0;background:#0e4f38;color:#faf8f3;text-decoration:none;padding:12px 24px;border-radius:999px;font-weight:600;font-size:14px">Open my dashboard</a>
      <p style="font-size:12px;color:#98a29a">Keep this link — it's your permanent record.</p>`),
  });
}

// --- lead nurture: free-audit visitors who never bought (day 1/4/9) ---
export async function sendNurture1Email({ email, url, publicId }) {
  const dash = `${BASE()}/o/${publicId}`;
  return send({
    to: email,
    subject: `What your free audit found on ${url.replace(/^https?:\/\//, '')}`,
    html: layout(`About your audit of <b>${url.replace(/^https?:\/\//, '')}</b>`, `
      <p style="font-size:14px;color:#3a463f">Your free run showed the first 5 directories — the remaining ~145 are where the compounding happens. A few things worth knowing before you decide:</p>
      <ul style="font-size:14px;color:#3a463f;line-height:1.7;padding-left:18px">
        <li><b>Real accounts, not fake profiles</b> — every submission gets its own mailbox account you can export (CSV with logins on your dashboard).</li>
        <li><b>Screenshot proof</b> — every accepted listing is photographed; see real examples at <a href="${BASE()}/proof/" style="color:#0e4f38">rankviper.com/proof</a>.</li>
        <li><b>Guaranteed counts</b> — we keep working the list until your plan's verified count lands, or we make it right.</li>
      </ul>
      ${dashBtn('See my dashboard', dash)}
      <p style="font-size:12px;color:#98a29a">Starter is $47.99 once — no subscription, listings stay up permanently.</p>`),
  });
}

export async function sendNurture2Email({ email, url, publicId }) {
  const dash = `${BASE()}/o/${publicId}`;
  return send({
    to: email,
    subject: `The question everyone asks about directory submissions`,
    html: layout(`"Do directory links still matter?"`, `
      <p style="font-size:14px;color:#3a463f">Fair question — here's the honest answer for <b>${url.replace(/^https?:\/\//, '')}</b>:</p>
      <p style="font-size:14px;color:#3a463f">Google devalued low-quality directory links years ago. But two things changed the math: <b>AI engines cite directories constantly</b> when answering "best X" questions (ChatGPT, Perplexity, Copilot pull from Yelp/Bing Places/niche lists), and <b>NAP-consistent citations</b> are still a confirmed local-ranking input. We submit to the directories that feed those answers — not 500 junk pages.</p>
      <p style="font-size:14px;color:#3a463f">Every submission is a real account with a real listing page and a screenshot — you'll see exactly which ones AI engines can cite.</p>
      ${dashBtn('My audit + dashboard', dash)}`),
  });
}

export async function sendNurture3Email({ email, url, publicId }) {
  const dash = `${BASE()}/o/${publicId}`;
  return send({
    to: email,
    subject: `Last note on your RankViper audit`,
    html: layout(`Wrapping up — <b>${url.replace(/^https?:\/\//, '')}</b>`, `
      <p style="font-size:14px;color:#3a463f">Final note on your audit. Two one-time plans, guaranteed verified-listing counts:</p>
      <ul style="font-size:14px;color:#3a463f;line-height:1.7;padding-left:18px">
        <li><b>Starter — $47.99</b>: 50 directories, 15 verified guaranteed, 30-day monitoring</li>
        <li><b>Complete — $197</b>: ~80–130 directories, big platforms claimed by hand, on-page fixes applied, a year of monitoring, 60 verified guaranteed</li>
      </ul>
      ${dashBtn('Pick up where I left off', dash)}
      <p style="font-size:12px;color:#98a29a">This is the last email about this audit — no further nudges. Your dashboard link stays live either way.</p>`),
  });
}

export async function sendCheckoutRecoveryEmail({ email, publicId, sku }) {
  const dash = `${BASE()}/o/${publicId}`;
  return send({
    to: email,
    subject: `Your RankViper order ${publicId} is still reserved`,
    html: layout(`Your <b>${sku.toUpperCase()}</b> order is waiting`, `
      <p style="font-size:14px;color:#3a463f">Your checkout session expired before payment completed — nothing was charged. The order is still held for you and a fresh checkout takes under a minute:</p>
      ${dashBtn('Finish checkout', dash)}
      <p style="font-size:12px;color:#98a29a">Open your dashboard and hit "Restart checkout" — Stripe issues a new link instantly. If this wasn't you, just ignore this email; the reservation expires on its own.</p>`),
  });
}

// --- post-purchase sequence (worker sweep sends these on day 1/3/30) ---
const dashBtn = (label, url) =>
  `<a href="${url}" style="display:inline-block;margin:14px 0;background:#0e4f38;color:#faf8f3;text-decoration:none;padding:12px 24px;border-radius:999px;font-weight:600;font-size:14px">${label}</a>`;

export async function sendNextStepsEmail({ email, publicId }) {
  const dash = `${BASE()}/o/${publicId}`;
  return send({
    to: email,
    subject: `Your RankViper run is underway — what happens next`,
    html: layout(`Your order <b>${publicId}</b> is in motion`, `
      <p style="font-size:14px;color:#3a463f">Quick orientation so nothing surprises you:</p>
      <ul style="font-size:14px;color:#3a463f;line-height:1.7;padding-left:18px">
        <li><b>Submissions land over days, not minutes</b> — directories review at their own pace; your dashboard tracks each one live.</li>
        <li><b>Every accepted listing gets a screenshot</b> — click any row to see the proof.</li>
        <li><b>If a directory needs info</b> the order pauses and asks on your dashboard — answering it there resumes the run automatically.</li>
        <li><b>Links flip to "live"</b> as they publish — we re-verify on a rolling schedule for your whole monitoring window.</li>
      </ul>
      ${dashBtn('Watch it live', dash)}`),
  });
}

export async function sendProgressEmail({ email, publicId, live, total }) {
  const dash = `${BASE()}/o/${publicId}`;
  return send({
    to: email,
    subject: `Progress on ${publicId} — ${live} live so far`,
    html: layout(`Day 3 check-in`, `
      <p style="font-size:14px;color:#3a463f"><b>${live}</b> of your <b>${total}</b> placements are live and verified already — more land as directories finish review.</p>
      <p style="font-size:14px;color:#3a463f">Nothing to do unless your dashboard asks for missing info — a yellow banner appears there if it does.</p>
      ${dashBtn('See the scoreboard', dash)}`),
  });
}

export async function sendReportReadyEmail({ email, publicId, live }) {
  const dash = `${BASE()}/o/${publicId}`;
  return send({
    to: email,
    subject: `30 days in — ${live} verified listings on ${publicId}`,
    html: layout(`Your month-one picture`, `
      <p style="font-size:14px;color:#3a463f"><b>${live}</b> verified live listings — every one proven with a screenshot on your dashboard.</p>
      <p style="font-size:14px;color:#3a463f">The compounding part starts now: AI assistants re-crawl these sources on their own schedule. The way to keep it moving:</p>
      <ul style="font-size:14px;color:#3a463f;line-height:1.7;padding-left:18px">
        <li><b>Content Autopilot</b> — answer-first articles published to your site, built to be the passage AI quotes, plus weekly site-health checks and your AI visibility score. $49.99/mo.</li>
      </ul>
      ${dashBtn('Review everything', dash)}
      <p style="font-size:12px;color:#98a29a">Reply to this email to add either — or grab them from your dashboard.</p>`),
  });
}

export async function sendReviewAskEmail({ email, publicId, live }) {
  const dash = `${BASE()}/o/${publicId}`;
  return send({
    to: email,
    subject: 'One line of feedback — how did your listings go?',
    html: layout(`Quick ask`, `
      <p style="font-size:14px;color:#3a463f">You've got <b>${live}</b> verified live listings with screenshot proof on your dashboard. If that was worth it, could you reply with one honest sentence about the experience?</p>
      <p style="font-size:14px;color:#3a463f">We're a small team — real words from real customers are what let us show up honestly next to companies with 1,000+ reviews. One line is plenty, and it helps the next business owner deciding whether this is real.</p>
      ${dashBtn('See your listings', dash)}
      <p style="font-size:13px;color:#67726a">Just hit reply — your note may be quoted on rankviper.com (first name + business only, and only with your ok).</p>`),
  });
}

// --- stage completion: ops pushed the on-page optimization to done ---
export async function sendOnpageDoneEmail({ email, publicId, before, after, improved }) {
  const dash = `${BASE()}/o/${publicId}`;
  return send({
    to: email,
    subject: `On-page SEO complete — score ${before} → ${after}/100`,
    html: layout(`Your on-page work is <b>done</b>`, `
      <p style="font-size:14px;color:#3a463f">We finished the on-page optimization on your site and re-audited it live — score moved <b>${before} → ${after}/100</b>${improved ? `, <b>${improved}</b> checks improved` : ''}.</p>
      <p style="font-size:14px;color:#3a463f">The full before/after report is on your dashboard under <b>On-page SEO</b> — every check, what changed, and the new score.</p>
      ${dashBtn('See the new report', dash)}
      <p style="font-size:12px;color:#98a29a">Off-page listings keep landing in parallel — each verified one appears on the same dashboard.</p>`),
  });
}

// --- stage completion: ops marked the content-autopilot stage done ---
export async function sendContentDoneEmail({ email, publicId, published, titles }) {
  const dash = `${BASE()}/o/${publicId}`;
  const list = (titles || []).filter(Boolean).slice(0, 5)
    .map(t => `<li style="margin:6px 0">“${t}”</li>`).join('');
  return send({
    to: email,
    subject: `Content Autopilot — ${published} article${published === 1 ? '' : 's'} published on your site`,
    html: layout(`Fresh content is <b>live</b>`, `
      <p style="font-size:14px;color:#3a463f">Your Content Autopilot batch is done — <b>${published}</b> article${published === 1 ? '' : 's'} published to your website:</p>
      ${list ? `<ul style="font-size:14px;color:#3a463f;padding-left:18px">${list}</ul>` : ''}
      <p style="font-size:14px;color:#3a463f">They're written answer-first so AI assistants can quote them — your dashboard tracks them under <b>Content &amp; site health</b>.</p>
      ${dashBtn('See published articles', dash)}`),
  });
}

// --- stage completion: ops pushed verified listings to the dashboard ---
export async function sendListingsLiveEmail({ email, publicId, count }) {
  const dash = `${BASE()}/o/${publicId}`;
  return send({
    to: email,
    subject: `${count} listing${count === 1 ? '' : 's'} just landed on your dashboard`,
    html: layout(`New listings <b>published</b>`, `
      <p style="font-size:14px;color:#3a463f">We pushed <b>${count}</b> listing${count === 1 ? '' : 's'} to your dashboard — every one with its live link, status and screenshot proof.</p>
      <p style="font-size:14px;color:#3a463f">Open your dashboard → <b>Off-page SEO</b> to see each directory, the submitted link and verification state.</p>
      ${dashBtn('Open my listings', dash)}`),
  });
}

export async function sendReconnectEmail({ email, publicId, platform, reason, domain }) {
  const dash = publicId ? `${BASE()}/o/${publicId}` : `${BASE()}/account`;
  return send({
    to: email,
    subject: 'Action needed — your site connection stopped working',
    html: layout('We lost access to your site', `
      <p style="font-size:14px;color:#3a463f">The ${platform || 'site'} credentials you connected${domain ? ` for ${domain}` : ''} are no longer being accepted${reason ? ` (<i style="color:#98a29a">${String(reason).slice(0, 140)}</i>)` : ''} — so automated work is paused.</p>
      <p style="font-size:14px;color:#3a463f">This usually means a password changed or a token expired. Reconnect takes a minute:</p>
      <a href="${dash}" style="display:inline-block;margin:14px 0;background:#0e4f38;color:#faf8f3;text-decoration:none;padding:12px 24px;border-radius:999px;font-weight:600;font-size:14px">Reconnect my site</a>
      <p style="font-size:12px;color:#98a29a">On your dashboard, click "update access" under the connect card and paste fresh credentials. If the new details fail too, reply here and we'll help.</p>`),
  });
}
