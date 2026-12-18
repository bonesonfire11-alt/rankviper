// scripts/build-404.mjs — branded 404 page in the shared shell.
import fs from 'node:fs';
import path from 'node:path';
import { head, nav, footer } from './lib/shell.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..');

const body = `
<main class="max-w-2xl mx-auto px-5 py-24 text-center">
  <div class="font-display text-[80px] leading-none text-pine-700">404</div>
  <h1 class="mt-4 text-2xl md:text-3xl font-medium tracking-tight">This page is not indexed.</h1>
  <p class="mt-3 text-ink-500 text-[15.5px] leading-relaxed max-w-md mx-auto">The URL you followed does not exist — a broken link, a typo, or a page that moved. Here is where to go instead:</p>
  <div class="mt-8 grid sm:grid-cols-2 gap-4 text-left">
    <a href="/" class="card lift p-5 block"><b class="font-semibold">Homepage</b><span class="block text-sm text-ink-500 mt-1">Free scan, pricing, and how it works</span></a>
    <a href="/tools/" class="card lift p-5 block"><b class="font-semibold">24 free SEO tools</b><span class="block text-sm text-ink-500 mt-1">Robots, meta, schema, redirects — no signup</span></a>
    <a href="/visibility/" class="card lift p-5 block"><b class="font-semibold">AI visibility check</b><span class="block text-sm text-ink-500 mt-1">What ChatGPT, Perplexity and Gemini say about you</span></a>
    <a href="/contact/" class="card lift p-5 block"><b class="font-semibold">Contact us</b><span class="block text-sm text-ink-500 mt-1">Lost an order link? We will recover it</span></a>
  </div>
  <a class="btn px-7 py-3 text-sm mt-8" href="/">Back to homepage</a>
</main>`;

fs.writeFileSync(path.join(ROOT, 'web', '404.html'), head({
  title: 'Page not found | RankViper',
  desc: 'The page you are looking for does not exist.',
}) + '\n' + nav() + '\n' + body + '\n' + footer());
console.log('404.html built');
