// src/indexer.mjs — push live listing URLs to search engines so backlinks get
// discovered faster. IndexNow covers Bing, Yandex, Naver, Seznam.
// Env: INDEXNOW_KEY (any uuid you generate once) + INDEXNOW_HOST (your domain that
// hosts the key file — only needed when submitting URLs under your own domain;
// for third-party listing pages we just ping their URLs, key host can be ours).
export async function pingIndexNow(urls) {
  const key = process.env.INDEXNOW_KEY;
  const host = process.env.INDEXNOW_HOST || new URL(process.env.PUBLIC_BASE_URL || 'http://localhost:4321').hostname;
  if (!key || !urls?.length) return { skipped: !key };
  const res = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ host, key, keyLocation: `https://${host}/${key}.txt`, urlList: urls.slice(0, 10000) }),
    signal: AbortSignal.timeout(15000),
  }).catch(e => ({ status: 0, statusText: String(e) }));
  return { status: res.status, submitted: urls.length };
}

// Best-effort per-URL ping for a single listing page.
export async function pingOne(url) {
  const key = process.env.INDEXNOW_KEY;
  if (!key || !url) return { skipped: true };
  const res = await fetch(`https://api.indexnow.org/indexnow?url=${encodeURIComponent(url)}&key=${key}`,
    { signal: AbortSignal.timeout(10000) }).catch(() => null);
  return { status: res?.status };
}
