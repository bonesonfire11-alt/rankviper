# Free CAPTCHA solver sidecar

`POST /solve-auto` — the contract `src/captcha.mjs` already speaks via `DL_SOLVER_URL`.

## Run it

```sh
cd solver
docker compose up -d          # or: pip install -r requirements.txt && python server.py
export DL_SOLVER_URL=http://localhost:8100    # Windows: setx DL_SOLVER_URL http://localhost:8100
```

## What it solves free

| Type | How |
|---|---|
| ALTCHA | Solved natively — SHA-256 proof-of-work, ~50-500ms, no ML |
| reCAPTCHA v2 / hCaptcha / Turnstile | Proxied to `UPSTREAM_SOLVER` when set |

## Full free stack (optional, bigger lift)

- `github.com/hisigma/universal-captcha-solver` — self-hosted YOLO vision solver for
  reCAPTCHA v2 + hCaptcha + ALTCHA. Run it, set `UPSTREAM_SOLVER=http://localhost:8000`.
- `github.com/Wawanahayy/captcha-skill` — Camoufox browser pool that clears Turnstile
  and returns Cloudflare clearance cookies (also unlocks `blocked` bot-walls).
- Paid fallback: set `DL_CAPSOLVER_KEY` or `DL_2CAPTCHA_KEY` (~$1-3/1000 solves) and
  the runner prefers it automatically.
