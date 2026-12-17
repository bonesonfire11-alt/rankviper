# solver/server.py — free CAPTCHA solver sidecar for directory-launcher.
#
#   POST /solve-auto  {"url": "...", "sitekey": "...", "type": "altcha|recaptcha-v2|hcaptcha|turnstile", "challenge": {...}}
#   -> {"token": "..."}
#
# ALTCHA is solved natively (SHA-256 proof-of-work — free, instant, no ML).
# Other types proxy to UPSTREAM_SOLVER (e.g. hisigma/universal-captcha-solver)
# when configured; otherwise they return 501 so the runner marks needs-manual.
import base64
import hashlib
import json
import os
import time

from fastapi import FastAPI
from pydantic import BaseModel
import httpx
import uvicorn

UPSTREAM = os.environ.get("UPSTREAM_SOLVER", "").rstrip("/")

app = FastAPI()


class SolveReq(BaseModel):
    url: str | None = None
    sitekey: str | None = None
    type: str | None = None
    challenge: dict | None = None


def solve_altcha(challenge: dict) -> str | None:
    alg = challenge.get("algorithm", "SHA-256").replace("SHA-", "sha")
    target = challenge["challenge"]
    salt = challenge["salt"]
    signature = challenge["signature"]
    max_n = int(challenge.get("maxnumber", challenge.get("maxNumber", 1_000_000)))
    try:
        h = hashlib.new(alg)
    except ValueError:
        return None
    start = time.time()
    for n in range(max_n + 1):
        if hashlib.new(alg, (salt + str(n)).encode()).hexdigest() == target:
            payload = {
                "algorithm": challenge.get("algorithm", "SHA-256"),
                "challenge": target,
                "number": n,
                "salt": salt,
                "signature": signature,
                "took": int((time.time() - start) * 1000),
            }
            return base64.b64encode(json.dumps(payload).encode()).decode()
    return None


@app.post("/solve-auto")
async def solve_auto(req: SolveReq):
    if req.type == "altcha" and req.challenge:
        token = solve_altcha(req.challenge)
        return {"token": token} if token else {"error": "altcha pow not found"}
    if UPSTREAM:
        async with httpx.AsyncClient(timeout=120) as c:
            r = await c.post(f"{UPSTREAM}/solve-auto", json=req.model_dump())
            return r.json()
    return {"error": "unsupported type without UPSTREAM_SOLVER"}, 501


@app.get("/health")
async def health():
    return {"ok": True, "upstream": bool(UPSTREAM)}


if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", "8100")))
