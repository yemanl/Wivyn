# Issue #3 verification evidence

Executed 2026-10-14 on macOS arm64, Node v22.22.3 and pnpm 10.6.0. Pi Durable, Pi AI, and Chord are pinned to 1.2.0. This records local verification; hosted CI must be inspected separately.

## Real model and process restart

With the user's engine-only `.env` configured for the local OpenAI-compatible gateway and model `antigravity/gemini-3.8-flash`, and port 4318 free:

```sh
node --env-file=.env scripts/real-provider-check.mjs
```

The script starts the production engine entrypoint against a temporary SQLite directory, obtains the app conversation identity, submits a public synthetic marker request, and polls the app-owned API until the answer is committed. It gracefully stops that process, starts another against the same directory, compares identity and complete request/answer records, and resubmits the identical request ID. The database is removed after shutdown. The key and raw provider diagnostics are never printed.

Observed output:

```json
{
  "result": "passed",
  "conversationId": "a519b084-20e5-4c47-a19f-b4b34adf11b3",
  "requestId": "473c19a1-383b-4db9-954b-13596fe1fb4b",
  "committedRequests": 1,
  "restartIdentity": "unchanged",
  "restartAnswer": "unchanged",
  "duplicateRequest": "unchanged",
  "answerSha256": "fd45b9d004115d92ac1435f17ebc96bbf7cce90bdd1f2456f4eb6e0f8e11df4f"
}
```

The answer contained the requested synthetic marker. This exercise verifies the configured gateway transport, committed answer visibility, process restart, and duplicate admission behavior. It does not establish exactly-once provider billing, power-loss safety, latency, or model quality.

## Offline checks

All commands below passed on the delivered branch:

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm smoke
OPENAI_API_KEY=wivyn-bundle-secret-sentinel WIVYN_MODEL_API_KEY=wivyn-bundle-secret-sentinel VITE_API_KEY=wivyn-bundle-secret-sentinel pnpm build
pnpm bundle-check
node scripts/check-docs.mjs
```

Eight contract/engine tests and three process lifecycle tests passed. The deterministic HTTP mock drives the actual provider SDK, Harness, and SQLite. Coverage includes settled answers, concurrent request deduplication, changed-payload conflicts, stable identity/history after reopening, interrupted generation from persisted input, keyless reopening without generation, fixed safe provider failures, HTTP polling/admission, malformed requests, and Host/Origin/body limits.

Interrupted requests may cause another provider call after restart; no partial answer is claimed as committed. The held-call test verifies one initial call, no additional call during keyless reopening, and one resumed call that settles after configuration returns. SIGKILL recovery requires manual stale-lock inspection. SQLite's upstream WAL synchronous NORMAL setting has no power-loss guarantee here.

Node's SQLite experimental warning and Vite's upstream Zod annotation warnings are nonfatal; typecheck, tests, build, and bundle checks still pass.

## Browser diagnostic

Playwright exercised the existing diagnostic page at 1440×1000 and 390×844. With `WIVYN_MODEL_ENABLED=0`, it showed **Engine connected** and **Agent not configured** together. The connection-check button worked with click and keyboard Tab/Enter. Stopping the dev processes produced **Engine disconnected**; restarting with the configured engine-only `.env` restored **Agent ready**. Reduced-motion preference was enabled at the mobile viewport. No visible content clipping occurred. Expected failed health requests appeared in the console while the engine was deliberately stopped; no screen-reader audit is claimed.

![Desktop diagnostic with an unconfigured agent](desktop-not-configured.png)

![Mobile diagnostic with an unconfigured agent](mobile-not-configured.png)
