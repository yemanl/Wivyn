# Web Research module (Issue #53 / track A)

Production Engine/private Electron wiring is implemented on the Issue #56 review branch; see [integration evidence](../../../../docs/evidence/p1-005d/README.md). The factory contract below remains authoritative.
`createWebExtension()` installs no tools. Trusted **private Engine** code may instantiate
`createWebExtension({ enabled: () => privateOwnerOptIn, search, fetch })` once and install
that extension on its existing registry before opening the existing Harness. A false
initial opt-in installs no sections/tools; enabling later requires registry reconfiguration.
An installed extension rechecks the callback before every invocation, after DNS, before
sending HTTP, on redirects and before returning output. Neither model arguments nor Skills
can set this callback. Do not expose these ports or configuration through diagnostic HTTP.

## Ports and ownership

- `search` is the explicit owner-selected provider adapter `{ id, search(input, signal) }`.
  No adapter means `provider_unavailable`. There is no default, credential lookup, retry
  loop, endpoint selection by the model or fallback. The trusted adapter must implement
  read-only provider search, honor abort, bound its own HTTP response parsing/credentials,
  and return only `{ sources: [{ url, title, snippet }], truncated }` (at most five sources,
  URL ≤2048, raw title ≤2000, raw snippet ≤8000 UTF-16 units). Unknown fields are rejected.
  This module bounds model input, concurrent dispatch, duration and returned metadata;
  it cannot sandbox arbitrary injected Engine JavaScript. Provider-specific network/auth
  code is intentionally separate from public page retrieval.
- Omit `fetch` in production to use system DNS and certificate-verified Node sockets.
  `fetch.resolve` and `fetch.dial` are trusted offline test seams, never model/IPC inputs.
  A dial implementation must honor the supplied abort signal and return a connected socket.
  Production uses a validated DNS IP directly; the URL hostname remains the Host/TLS identity.
  Before sending the GET, the common path verifies the actual socket's public peer equals
  that selected address. No second DNS lookup, pooled socket, ambient proxy, cookie jar,
  credential header, arbitrary method/body, browser or subresource request exists.
- Contracts are exported by compiled `@wivyn/contracts`; production consumers use the package entrypoint. Track D adds the selected Brave adapter, explicit Engine startup configuration, persisted owner revocation, sticky history/HTTP exclusion and mounted controls. Offline transport seams exist only in the separately compiled E2E Engine.

## Bounds and output

One extension instance shares four concurrent slots across search/fetch. Each invocation
has an eight-second deadline including DNS, TLS and body; cancellation aborts its socket.
A non-cooperative search adapter retains its slot until its promise settles. System DNS
cannot be forcibly stopped, but its late answer cannot initiate a connection after abort.
Only the first validated answer is dialed; there is no connectivity fallback to another IP.
All ≤16 DNS answers must be public; special IPv4 ranges and non-global/special IPv6 ranges
are conservatively denied. Local names, credentials, non-HTTP(S), nonstandard ports and
HTTPS-to-HTTP downgrade redirects are denied. Up to three redirects are independently
validated, resolved and pinned. Revocation prevents subsequent requests; it cannot unsend
an already dispatched provider query/GET.

Response headers ≤16 KiB; body ≤256 KiB (advertised length and actual stream); only status
200 with `text/html`/`text/plain`, optional UTF-8 charset. Only identity encoding is accepted:
compressed responses are rejected without decompression, preventing expansion. Fatal UTF-8
decode and control-character checks precede deterministic HTML token scanning. The scan
omits comments and script/style/template/noscript/iframe/object/svg blocks, handles a small
explicit entity set and never executes code. This is a conservative text extractor, not
browser-equivalent layout or full HTML readability. Malformed markup may lose text.

Output is strict, marked `untrusted: true`, and capped at 100000 serialized UTF-8 bytes.
Text ≤16000, title ≤240, snippets ≤1000 UTF-16 units, without cutting surrogate pairs.
Truncation is explicit. Search source IDs `S1`–`S5` are scoped to that tool result;
fetch returns `S1`, requested normalized URL, actual final `fetchedUrl`, media type and
Engine retrieval timestamp. Search timestamps describe retrieval, not publication dates.
Snippets are provider excerpts, not proof the page was fetched. Cite URLs with IDs.
Only allowlisted error codes leave the tools; raw network/provider errors do not.

Both native tools are `callers: ['model']`, `replay: 'unsafe'`: interrupted invocations
fail closed rather than resend a possibly paid/provider-observed call. A new explicit
invocation may retry and observe different data. Already committed native results remain
in private SQLite and can be reused after opt-out; opt-out is not erasure. D owns the
sticky private-history marker and HTTP exclusion before scheduling recovery.

## Standalone verification

From repository root:

```sh
pnpm exec tsx --conditions=development --test apps/engine/src/web/*.test.ts
pnpm exec tsc -p apps/engine/src/web/tsconfig.build.json
```

The latter emits an isolated review build to ignored `dist/web-module/`. No default test
glob, shared build config, lockfile or runtime bootstrap changed. Evidence and D handoff
are in [track A evidence](../../../../docs/evidence/p1-005a/README.md).
