// RankViper live chat widget — mount with RVChat.init('o:<publicId>'|'c:<customerId>')
(function () {
  let THREAD = null, open = false, timer = null, seen = 0;
  const css = document.createElement('style');
  css.textContent = `
    #rvchat-btn{position:fixed;right:18px;bottom:18px;z-index:9998;width:52px;height:52px;border-radius:999px;
      background:#0e4f38;color:#fff;border:none;cursor:pointer;box-shadow:0 6px 20px rgba(14,79,56,.35);
      display:flex;align-items:center;justify-content:center;transition:transform .15s}
    #rvchat-btn:hover{transform:scale(1.06)}
    #rvchat-badge{position:absolute;top:-2px;right:-2px;background:#c92a2a;color:#fff;font-size:10px;font-weight:700;
      min-width:18px;height:18px;border-radius:999px;display:flex;align-items:center;justify-content:center;padding:0 4px}
    #rvchat-panel{position:fixed;right:18px;bottom:80px;z-index:9999;width:min(340px,calc(100vw - 36px));height:440px;
      background:#fff;border-radius:16px;box-shadow:0 12px 40px rgba(0,0,0,.25);display:none;flex-direction:column;overflow:hidden;border:1px solid #e7e2d8}
    #rvchat-panel.open{display:flex}
    #rvchat-head{background:#0e4f38;color:#fff;padding:14px 16px;font-weight:700;font-size:14px}
    #rvchat-head small{display:block;font-weight:400;font-size:11px;opacity:.8;margin-top:2px}
    #rvchat-msgs{flex:1;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:8px;background:#faf8f3}
    .rvm{max-width:82%;padding:9px 12px;border-radius:14px;font-size:13px;line-height:1.45;white-space:pre-wrap;word-break:break-word}
    .rvm.customer{align-self:flex-end;background:#0e4f38;color:#fff;border-bottom-right-radius:4px}
    .rvm.ops{align-self:flex-start;background:#fff;border:1px solid #e7e2d8;color:#26302a;border-bottom-left-radius:4px}
    .rvm-time{display:block;font-size:10px;opacity:.6;margin-top:3px}
    #rvchat-foot{display:flex;gap:8px;padding:10px;border-top:1px solid #e7e2d8;background:#fff}
    #rvchat-in{flex:1;border:1px solid #ddd5c5;border-radius:10px;padding:9px 10px;font-size:13px;outline:none;font-family:inherit}
    #rvchat-send{background:#0e4f38;color:#fff;border:none;border-radius:10px;padding:0 16px;font-weight:700;cursor:pointer;font-size:13px}
    #rvchat-empty{color:#98a29a;font-size:12px;text-align:center;margin:auto;padding:0 24px}`;
  document.head.appendChild(css);

  const btn = document.createElement('button');
  btn.id = 'rvchat-btn'; btn.setAttribute('aria-label', 'Chat with support');
  btn.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;
  const badge = document.createElement('span'); badge.id = 'rvchat-badge'; badge.style.display = 'none';
  btn.appendChild(badge);

  const panel = document.createElement('div');
  panel.id = 'rvchat-panel';
  panel.innerHTML = `
    <div id="rvchat-head">RankViper support<small>Typical reply: a few minutes during working hours</small></div>
    <div id="rvchat-msgs"></div>
    <div id="rvchat-foot">
      <input id="rvchat-in" placeholder="Type your question…" maxlength="2000">
      <button id="rvchat-send">Send</button>
    </div>`;
  document.body.appendChild(btn); document.body.appendChild(panel);

  const msgsEl = () => panel.querySelector('#rvchat-msgs');
  const inEl = () => panel.querySelector('#rvchat-in');

  async function poll() {
    if (!THREAD) return;
    const r = await fetch(`/api/chat/messages?thread=${encodeURIComponent(THREAD)}`).then(r => r.json()).catch(() => null);
    if (!r?.messages) return;
    const el = msgsEl();
    if (!r.messages.length && !seen) { el.innerHTML = `<div id="rvchat-empty">Questions about your order, connecting your site, or anything else — send a message and we'll reply here.</div>`; }
    else {
      el.innerHTML = r.messages.map(m =>
        `<div class="rvm ${m.sender}">${m.body.replace(/</g, '&lt;')}<span class="rvm-time">${m.sender === 'ops' ? 'RankViper' : 'you'} · ${new Date(m.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span></div>`).join('');
      el.scrollTop = el.scrollHeight;
    }
    const opsNew = r.messages.filter(m => m.sender === 'ops' && m.id > seen).length;
    seen = Math.max(seen, ...r.messages.map(m => m.id), 0);
    badge.style.display = (!open && opsNew > 0) ? 'flex' : 'none';
    if (opsNew > 0) badge.textContent = opsNew;
  }

  async function send() {
    const body = inEl().value.trim();
    if (!body || !THREAD) return;
    inEl().value = '';
    await fetch('/api/chat/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ thread: THREAD, body }) });
    poll();
  }

  btn.onclick = () => { open = !open; panel.classList.toggle('open', open); if (open) { badge.style.display = 'none'; poll(); } };
  panel.querySelector('#rvchat-send').onclick = send;
  inEl().addEventListener('keydown', e => { if (e.key === 'Enter') send(); });

  window.RVChat = {
    init(thread) {
      if (THREAD) return;            // single mount per page
      THREAD = thread;
      btn.style.display = 'flex';
      poll();
      timer = setInterval(poll, 8000);
    },
  };
  btn.style.display = 'none';        // hidden until init() with a valid thread
})();
