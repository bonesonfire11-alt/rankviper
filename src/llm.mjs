// src/llm.mjs — one client for every LLM feature in the product.
// Priority: OPENROUTER_API_KEY (any model incl. vision) → ANTHROPIC_API_KEY → OPENAI_API_KEY.
// Set LLM_MODEL to override; defaults chosen cheap. Returns null when unconfigured —
// every caller must degrade gracefully.

const OR_MODEL = process.env.LLM_MODEL || 'google/gemini-2.5-flash';
const ANT_MODEL = process.env.LLM_MODEL || 'claude-haiku-4-5-20251001';
// LLM_MODEL may carry an OpenRouter-style slug (openai/gpt-4o-mini) —
// the direct OpenAI API wants the bare name.
const OAI_MODEL = (process.env.LLM_MODEL || 'gpt-4o-mini').replace(/^openai\//, '');

// If the primary model's account is out of credits / rate-limited, walk a
// chain of free-tier models before giving up. LLM_FALLBACKS env overrides.
const FALLBACKS = (process.env.LLM_FALLBACKS ||
  'google/gemma-4-31b-it:free,google/gemma-4-26b-a4b-it:free,nvidia/nemotron-3.5-super-vl:free,nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free,z-ai/glm-5.3:free')
  .split(',').map(s => s.trim()).filter(Boolean);

async function orChat({ model, maxTokens, messages, timeoutMs = 45000 }) {
  const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` },
    body: JSON.stringify({ model, max_tokens: maxTokens, messages }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const j = await r.json().catch(() => null);
  const content = j?.choices?.[0]?.message?.content;
  if (content) return { content, model };
  console.error(`[llm] ${model} →`, JSON.stringify(j?.error || j).slice(0, 140));
  return null;
}

// try primary model, then each free fallback — first content wins
async function orChatWithFallback(payload) {
  const hit = await orChat({ ...payload, model: OR_MODEL }).catch(() => null);
  if (hit) return hit;
  for (const model of FALLBACKS) {
    const alt = await orChat({ ...payload, model }).catch(() => null);
    if (alt) return alt;
  }
  return null;
}

export function llmConfigured() {
  return !!(process.env.OPENROUTER_API_KEY || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY
    || process.env.ANTHROPIC_API_KEY || process.env.OPENAI_API_KEY);
}

const GEM_KEY = () => process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
const GEM_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

// Google AI Studio — free tier covers ~1,500 calls/day incl. vision.
async function gemCall(parts, { maxTokens = 700 } = {}) {
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEM_MODEL}:generateContent?key=${GEM_KEY()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: { maxOutputTokens: maxTokens },
    }),
    signal: AbortSignal.timeout(60000),
  }).then(r => r.json()).catch(() => null);
  const text = (r?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
  if (!text && r?.error) console.error('[llm] gemini:', JSON.stringify(r.error).slice(0, 160));
  return text || null;
}

// text completion. returns {provider, text} or null.
// Provider order: funded OpenAI → Gemini free tier → OpenRouter (paid or
// free fallback models) → Anthropic. First non-null answer wins.
export async function askText(prompt, { maxTokens = 700, system } = {}) {
  if (process.env.OPENAI_API_KEY) {
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: JSON.stringify({
        model: OAI_MODEL, max_tokens: maxTokens,
        messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(45000),
    }).then(r => r.json()).catch(() => null);
    if (r?.choices?.[0]?.message?.content) return { provider: 'openai', text: r.choices[0].message.content };
    if (r?.error) console.error('[llm] openai:', JSON.stringify(r.error).slice(0, 160));
  }
  if (GEM_KEY()) {
    const text = await gemCall([{ text: (system ? system + '\n\n' : '') + prompt }], { maxTokens });
    return text ? { provider: 'gemini', text } : null;
  }
  if (process.env.ANTHROPIC_API_KEY) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: ANT_MODEL, max_tokens: maxTokens,
        ...(system ? { system } : {}),
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(45000),
    }).then(r => r.json()).catch(() => null);
    const text = (r?.content || []).map(c => c.text || '').join('\n');
    return text ? { provider: 'anthropic', text } : null;
  }
  if (process.env.OPENROUTER_API_KEY) {
    const hit = await orChatWithFallback({
      maxTokens,
      messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }],
    });
    return hit ? { provider: 'openrouter', text: hit.content, model: hit.model } : null;
  }
  return null;
}

// vision: pngBase64 + prompt → text. OpenRouter + OpenAI take data-URL images;
// Anthropic takes {type:'image',source:{media_type,data}}.
export async function askVision(prompt, pngBase64, { maxTokens = 900, system, model, json } = {}) {
  const dataUrl = `data:image/png;base64,${pngBase64}`;
  if (process.env.OPENAI_API_KEY) {
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: JSON.stringify({
        model: (model || OAI_MODEL).replace('openai/', ''), max_tokens: maxTokens,
        ...(json ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          ...(system ? [{ role: 'system', content: system }] : []),
          { role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: dataUrl } }] },
        ],
      }),
      signal: AbortSignal.timeout(60000),
    }).then(r => r.json()).catch(() => null);
    if (r?.choices?.[0]?.message?.content) return r.choices[0].message.content;
    if (r?.error) console.error('[llm] openai vision:', JSON.stringify(r.error).slice(0, 160));
  }
  if (GEM_KEY()) {
    return gemCall([
      { inline_data: { mime_type: 'image/png', data: pngBase64 } },
      { text: prompt },
    ], { maxTokens });
  }
  if (process.env.ANTHROPIC_API_KEY) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: ANT_MODEL, max_tokens: maxTokens,
        ...(system ? { system } : {}),
        messages: [{ role: 'user', content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: pngBase64 } },
          { type: 'text', text: prompt },
        ] }],
      }),
      signal: AbortSignal.timeout(60000),
    }).then(r => r.json()).catch(() => null);
    return (r?.content || []).map(c => c.text || '').join('\n') || null;
  }
  if (process.env.OPENROUTER_API_KEY) {
    const hit = await orChatWithFallback({
      maxTokens, timeoutMs: 60000,
      messages: [
        ...(system ? [{ role: 'system', content: system }] : []),
        { role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: dataUrl } }] },
      ],
    });
    return hit?.content || null;
  }
  return null;
}

// JSON extraction tolerant of ```json fences + prose around it.
export function parseJSON(text) {
  if (!text) return null;
  const m = text.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}
