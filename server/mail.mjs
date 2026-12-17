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

export async function sendReportEmail({ email, url, lid, score, grade, auth, issues }) {
  const report = `${BASE()}/r/${lid}`;
  return send({
    to: email,
    subject: `Your RankViper report — ${url.replace(/^https?:\/\//, '')} scored ${score}/100`,
    html: layout(`Your site scored <b style="color:#0e4f38">${score}/100</b> (grade ${grade})`, `
      <p style="font-size:14px;color:#3a463f">Off-page authority estimate: <b>${auth ?? '—'}/100</b> · ${issues} items need attention.</p>
      <a href="${report}" style="display:inline-block;margin:14px 0;background:#0e4f38;color:#faf8f3;text-decoration:none;padding:12px 24px;border-radius:999px;font-weight:600;font-size:14px">View your full report</a>
      <p style="font-size:13px;color:#67726a">Your fixes are listed inside — unlock them + we verify each fix ($99.99), get listed on top-authority directories ($149.99), or both ($199.99).</p>`),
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

export async function sendOrderEmail({ email, publicId, sku }) {
  const dash = `${BASE()}/o/${publicId}`;
  return send({
    to: email,
    subject: `RankViper order ${publicId} — your dashboard`,
    html: layout(`Order <b>${publicId}</b> (${sku}) received`, `
      <p style="font-size:14px;color:#3a463f">Your run starts shortly — watch every submission live, with screenshot proof, on your dashboard:</p>
      <a href="${dash}" style="display:inline-block;margin:14px 0;background:#0e4f38;color:#faf8f3;text-decoration:none;padding:12px 24px;border-radius:999px;font-weight:600;font-size:14px">Open my dashboard</a>
      <p style="font-size:12px;color:#98a29a">Keep this link — it's your permanent record.</p>`),
  });
}
