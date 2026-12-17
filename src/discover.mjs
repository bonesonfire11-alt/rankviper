// Find the submission/registration entry point on a directory site.
const SUBMIT_PATTERNS = [
  /submit (your |a )?(site|url|link|website|business|listing|company|tool|product|store|software|startup|app)/i,
  /add (your |a )?(site|url|link|website|business|listing|company|tool|product|store|startup|free listing)/i,
  /list (your|a) (site|business|company|tool|product|store|startup)/i,
  /get listed|get your (site|business) listed|claim (your |this )?(listing|profile|business|page)/i,
  /add url|add link|suggest (a )?(site|link|tool|product)/i,
  /advertise (with us|your business)/i,
  /submit/i,
];

const SIGNUP_PATTERNS = [/sign ?up|register|join (us|now|free)|create (an? )?account/i];

function score(text, href) {
  const hay = `${text || ''} ${href || ''}`;
  for (let i = 0; i < SUBMIT_PATTERNS.length; i++) {
    if (SUBMIT_PATTERNS[i].test(hay)) return 100 - i;
  }
  if (SIGNUP_PATTERNS.some(p => p.test(hay))) return 10;
  return 0;
}

export async function findSubmitLink(page) {
  const links = await page.$$eval('a[href]', as =>
    as.map(a => ({
      text: (a.innerText || a.getAttribute('aria-label') || a.title || '').trim().slice(0, 120),
      href: a.href,
      rel: a.rel || '',
    }))
  );
  let best = null;
  for (const l of links) {
    if (!l.href || /^javascript:|^mailto:|^#/.test(l.href)) continue;
    const s = score(l.text, l.href);
    if (s > 0 && (!best || s > best.s)) best = { ...l, s };
  }
  return best; // {text, href, s} | null
}
