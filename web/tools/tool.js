// web/tools/tool.js — shared runner for all free tools: form → POST → rendered result.
(function () {
  const form = document.getElementById('tform');
  if (!form) return;
  const out = document.getElementById('out');
  const tool = form.dataset.tool;
  const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const val = id => (document.getElementById(id)?.value || '').trim();
  const chk = id => !!document.getElementById(id)?.checked;

  function payload() {
    const urls = val('f-urls').split('\n').map(s => s.trim()).filter(Boolean);
    const lines = val('f-textlist').split('\n').map(s => s.trim()).filter(Boolean);
    const p = {};
    if (val('f-url')) p.url = val('f-url');
    if (val('f-text')) p.text = val('f-text');
    if (val('f-keyword')) p.keyword = val('f-keyword');
    if (val('f-ua')) p.ua = val('f-ua');
    if (urls.length) p.urls = urls;
    if (lines.length) {
      if (tool === 'kw-cluster') p.keywords = lines.join('\n');
      else if (tool === 'slug-gen') p.titles = lines;
      else p.keywords = lines.join('\n');
    }
    if (val('f-text') && tool === 'topical-map') p.topic = val('f-text');
    if (val('f-text') && tool === 'content-brief') p.keyword = val('f-text');
    if (tool === 'robots-gen') { p.sitemap = val('f-sitemap'); p.blockAi = chk('f-blockai'); p.blockAll = chk('f-blockall'); p.extra = val('f-extra'); }
    if (tool === 'schema-gen') {
      p.type = val('f-type');
      try { p.data = JSON.parse(val('f-data') || '{}'); } catch { throw new Error('fields must be valid JSON'); }
    }
    if (!p.url && !p.urls && !p.text && !p.keywords && !p.titles && tool !== 'robots-gen' && tool !== 'schema-gen') throw new Error('enter a URL or text first');
    return p;
  }

  // ---- generic result renderer ----
  function renderAny(v, key) {
    if (v === null || v === undefined) return '<span style="color:var(--mut)">—</span>';
    if (typeof v === 'boolean') return v ? '<span class="pill ok">yes</span>' : '<span class="pill bad">no</span>';
    if (typeof v === 'number') return esc(v);
    if (typeof v === 'string') {
      if (/^https?:\/\//.test(v) && v.length < 200) return `<a href="${esc(v)}" target="_blank" rel="noopener">${esc(v)}</a>`;
      return esc(v);
    }
    if (Array.isArray(v)) {
      if (!v.length) return '<span style="color:var(--mut)">none</span>';
      if (v.every(x => typeof x !== 'object' || x === null)) return `<ul style="margin:4px 0;padding-left:18px">${v.map(x => `<li>${renderAny(x)}</li>`).join('')}</ul>`;
      // array of objects → table
      const keys = [...new Set(v.flatMap(o => Object.keys(o || {})))];
      if (keys.length > 8) return `<pre>${esc(JSON.stringify(v, null, 2))}</pre>`;
      return `<table><tr>${keys.map(k => `<th>${esc(k)}</th>`).join('')}</tr>${v.map(o => `<tr>${keys.map(k => `<td>${renderAny(o?.[k])}</td>`).join('')}</tr>`).join('')}</table>`;
    }
    if (typeof v === 'object') {
      // special: big text payloads
      const keys = Object.keys(v);
      if (keys.length > 14) return `<pre>${esc(JSON.stringify(v, null, 2))}</pre>`;
      return `<table>${keys.map(k => `<tr><th style="width:180px">${esc(k)}</th><td>${renderAny(v[k], k)}</td></tr>`).join('')}</table>`;
    }
    return esc(String(v));
  }

  function render(data) {
    out.innerHTML = '';
    // code-style outputs get a pre + copy button
    for (const k of ['robotsTxt', 'llmsTxt', 'jsonld']) {
      if (data[k]) {
        const pre = document.createElement('pre');
        pre.textContent = data[k];
        const btn = document.createElement('button');
        btn.className = 'copy'; btn.textContent = 'copy';
        btn.onclick = () => { navigator.clipboard.writeText(data[k]); btn.textContent = 'copied!'; setTimeout(() => btn.textContent = 'copy', 1500); };
        pre.appendChild(btn);
        const card = document.createElement('div'); card.className = 'card';
        card.appendChild(pre);
        out.appendChild(card);
        delete data[k];
      }
    }
    const card = document.createElement('div');
    card.className = 'card';
    card.innerHTML = renderAny(data);
    out.appendChild(card);
    // CSV export for any table-shaped data
    const arr = Object.values(data).find(v => Array.isArray(v) && v.length && typeof v[0] === 'object');
    if (arr) {
      const btn = document.createElement('button');
      btn.className = 'csv'; btn.textContent = 'Export CSV';
      btn.onclick = () => {
        const keys = [...new Set(arr.flatMap(o => Object.keys(o)))];
        const csv = [keys.join(',')].concat(arr.map(o => keys.map(k => `"${String(typeof o[k] === 'object' ? JSON.stringify(o[k]) : o[k] ?? '').replace(/"/g, '""')}"`).join(','))).join('\n');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
        a.download = `${tool}-results.csv`;
        a.click();
      };
      out.prepend(btn);
    }
    out.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  form.addEventListener('submit', async e => {
    e.preventDefault();
    let body;
    try { body = payload(); } catch (err) { out.innerHTML = `<div class="card err">${esc(err.message)}</div>`; return; }
    out.innerHTML = '<div class="card"><span class="spin"></span> running — fetches can take 10-20 seconds for bulk lists…</div>';
    try {
      const r = await fetch(`/api/tools/${tool}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
      render(data);
    } catch (err) {
      out.innerHTML = `<div class="card err">Error: ${esc(err.message)}</div>`;
    }
  });
})();
