// server/aiprobes.mjs — probe the three big AI answer engines with LIVE web retrieval.
// ChatGPT (OpenAI responses + web_search), Gemini (google_search grounding),
// Perplexity (sonar via OpenRouter — perplexity's own search-enabled engine).
// Every probe returns { answer, citations } — real URLs the engine retrieved.

// backup path: gpt models through openrouter + web plugin — same chatgpt-family
// engine with live retrieval, paid by openrouter credits when the direct
// openai balance is empty. keeps the chatgpt probe alive through billing gaps.
async function chatGptViaOpenRouter(query) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) return null;
  try {
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: process.env.CHATGPT_OR_MODEL || 'openai/gpt-4o',
        max_tokens: 800,
        plugins: [{ id: 'web' }],
        messages: [{ role: 'user', content: query }],
      }),
      signal: AbortSignal.timeout(50000),
    });
    const j = await r.json();
    const msg = j.choices?.[0]?.message;
    if (!msg?.content) return null;
    const annotated = (msg.annotations || []).filter(a => a.type === 'url_citation').map(a => a.url_citation?.url).filter(Boolean);
    return { engine: 'chatgpt', answer: msg.content, citations: [...new Set(annotated)] };
  } catch { return null; }
}

export async function probeChatGPT(query) {
  const key = process.env.OPENAI_API_KEY;
  if (key) {
    try {
      const r = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: process.env.OPENAI_SEARCH_MODEL || 'gpt-4.1',
          tools: [{ type: 'web_search' }],
          input: query,
        }),
        signal: AbortSignal.timeout(45000),
      });
      const j = await r.json();
      if (!j.error && j.status === 'completed') {
        const contents = (j.output || []).filter(o => o.type === 'message').flatMap(o => o.content || []);
        const answer = contents.filter(c => c.type === 'output_text').map(c => c.text).join('\n');
        const citations = contents.flatMap(c => c.annotations || []).filter(a => a.type === 'url_citation').map(a => a.url).filter(Boolean);
        return { engine: 'chatgpt', answer, citations: [...new Set(citations)] };
      }
    } catch { /* fall through to openrouter */ }
  }
  return chatGptViaOpenRouter(query);
}

async function geminiOnce(query, key) {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${process.env.GEMINI_SEARCH_MODEL || 'gemini-3.5-flash'}:generateContent?key=${key}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: query }] }],
      tools: [{ google_search: {} }],
    }),
    signal: AbortSignal.timeout(45000),
  });
  const j = await r.json();
  const cand = j.candidates?.[0];
  if (!cand) return null;
  const answer = (cand.content?.parts || []).map(p => p.text || '').join('\n');
  const chunks = cand.groundingMetadata?.groundingChunks || [];
  const citations = [...new Set(chunks.map(c => c.web?.uri).filter(Boolean))];
  return { engine: 'gemini', answer, citations };
}

// openrouter fallback: gemini models + their web-search plugin — same engine
// with live retrieval, paid for by openrouter credits when the direct free
// keys are quota-dead (billing on ai studio is not required)
async function geminiViaOpenRouter(query) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) return null;
  try {
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: process.env.GEMINI_OR_MODEL || 'google/gemini-3.8-flash',
        max_tokens: 800,
        plugins: [{ id: 'web' }],
        messages: [{ role: 'user', content: query }],
      }),
      signal: AbortSignal.timeout(50000),
    });
    const j = await r.json();
    const msg = j.choices?.[0]?.message;
    if (!msg?.content) return null;
    const annotated = (msg.annotations || []).filter(a => a.type === 'url_citation').map(a => a.url_citation?.url).filter(Boolean);
    return { engine: 'gemini', answer: msg.content, citations: [...new Set(annotated)] };
  } catch { return null; }
}

// rotate through all configured gemini keys — free-tier keys each carry their
// own daily grounding quota, so a second key doubles the probing budget.
// when every direct key is exhausted, fall back to gemini-via-openrouter.
export async function probeGemini(query) {
  const keys = [process.env.GEMINI_API_KEY, process.env.GEMINI_API_KEY_2].filter(Boolean);
  for (const key of keys) {
    try {
      const r = await geminiOnce(query, key);
      if (r) return r;
    } catch { /* try next key */ }
  }
  return geminiViaOpenRouter(query);
}

export async function probePerplexity(query) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) return null;
  try {
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: 'perplexity/sonar',
        max_tokens: 400,
        messages: [{ role: 'user', content: query }],
      }),
      signal: AbortSignal.timeout(45000),
    });
    const j = await r.json();
    const msg = j.choices?.[0]?.message;
    if (!msg) return null;
    const answer = msg.content || '';
    // citations arrive as url_citation annotations on the message (OpenRouter
    // normalizes perplexity's citation array into the OpenAI annotation shape)
    const annotated = (msg.annotations || []).filter(a => a.type === 'url_citation').map(a => a.url_citation?.url).filter(Boolean);
    const plain = j.citations || msg.citations || [];
    const citations = [...new Set([...annotated, ...plain])];
    return { engine: 'perplexity', answer, citations };
  } catch { return null; }
}

// probe all engines in parallel — nulls for any that fail, never throws
export async function probeAll(query) {
  const [chatgpt, gemini, perplexity] = await Promise.all([
    probeChatGPT(query).catch(() => null),
    probeGemini(query).catch(() => null),
    probePerplexity(query).catch(() => null),
  ]);
  return { chatgpt, gemini, perplexity };
}

function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// did this engine's answer name the brand / cite the domain?
export function engineVerdict(result, host, brand) {
  if (!result) return { probed: false };
  const domainRe = new RegExp(escRe(host), 'i');
  const brandRe = new RegExp(escRe(brand), 'i');
  const negative = /don't have|no information|cannot find|not familiar|unable to find|couldn't find/i.test((result.answer || '').slice(0, 400));
  const named = (domainRe.test(result.answer || '') || brandRe.test(result.answer || '')) && !negative;
  const cited = (result.citations || []).some(c => { try { return new URL(c).hostname.replace(/^www\./, '') === host; } catch { return false; } });
  return { probed: true, named, cited, citations: (result.citations || []).slice(0, 8), excerpt: (result.answer || '').slice(0, 400) };
}
