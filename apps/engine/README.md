# Wivyn engine

The Node HTTP engine listens only on `127.0.0.1:4318`. Run it with the root `pnpm dev`, or use `pnpm --filter @wivyn/engine start` after `pnpm build`.

`GET /health` returns a validated service health response. `POST /messages` validates a JSON submission, then returns HTTP 501 with a typed `runtime_unavailable` event. It never calls a model or saves data. Inputs must be JSON, at most 16 KiB, and conform to [contracts](../../docs/CONTRACTS.md).

Requests must have the exact loopback Host. Browser requests must originate at `http://127.0.0.1:5173`. Requests without Origin are allowed for local CLI clients. This is not local-client authentication. See [security](../../docs/SECURITY.md) for remaining gates.

`pnpm smoke` exercises the real HTTP server on an ephemeral loopback port. `pnpm test` also checks root process lifecycle. Pi Durable and SQLite remain unimplemented.
