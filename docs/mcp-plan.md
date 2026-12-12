# MCP server and access tokens

Packrat serves MCP from the same Bun AOT executable as the web UI. The TypeScript implementation follows the protocol and authorisation behaviour of [`rcarmo/umcp` v0.3.2](https://github.com/rcarmo/umcp/tree/f2b3c92b24c36403d76d1914c186bcac6f522e60). It needs no Python process and can share the archive listener or use a dedicated bind address. This document records the v1 implementation and release checks. See [MCP and access tokens](mcp.md) for client and operator setup.

The baseline is Bun 1.4.5 on `prep/bun-1.4.5`: the dependency upgrade passed type checking and all 180 tests. The Linux x86-64 [AOT build](aot-release.md) passed capture, PDF export and source-PDF text checks. Keep MCP opt-in and preserve that baseline.

## First release

- **Read and search (`archive:read`).** Expose `search_captures`, `get_capture`, and `read_capture_text`. Reuse `searchCaptures`, `listCaptures`, `getCaptureById`, and the existing PDF/capture text paths. Validate inputs and cap page sizes and text bytes. Return structured metadata or bounded text, not raw HTML, database blobs, or local file paths. Treat archived text as untrusted content.
- **Submit (`archive:submit`).** `submit_capture` queues one HTTP(S) URL and returns a job ID; it does not wait for the capture to finish. Share the capture enqueue path with `POST /api/captures` and keep the existing URL validation, network restrictions, freshness reuse and capture limits. Do not expose `force` in v1. If the client supplies an idempotency key, scope it to the token so a retry cannot reveal or reuse another client's job. Apply a per-token submission limit so one client cannot flood the shared queue.
- **Check submission (`archive:submit`).** `get_capture_job` reports a submitted job's status and resulting capture ID, if any. Record token ownership when enqueuing, return only safe status fields, and do not expose another token's jobs or internal diagnostics. Use `archive:read` to read or search the resulting archive entry.
- **Edit notes and tags (`archive:annotate`).** Expose `set_capture_note`, `add_capture_tag` and `remove_capture_tag` for a single capture ID. Match existing HTTP behaviour: set or explicitly clear a note, keep its 10,000-character limit, and use the same tag normalisation. Add or remove one tag at a time; retries must not create duplicate tags or fail when a tag is already removed. Share the mutation logic with the existing routes, including homepage cache invalidation for tag changes. Return the updated note or tags. Include notes and tags when `get_capture` reads metadata. No bulk or archive-wide tag changes.
- Mount an opt-in `/mcp` route in `src/server.ts`. Route only that exact path to the MCP handler before the existing Basic Auth gate. Keep Basic Auth on the UI and existing HTTP API. Never accept MCP tokens on those routes or let `PACKRAT_AUTH_DISABLED=1` make `/mcp` anonymous. Do not expose browser-based token management without admin authentication.
- Ship the stateless Streamable HTTP subset below. Session IDs, SSE, legacy transports, resources, prompts and progress are outside v1. A client that needs those features or OAuth is outside the first compatibility target.
- Leave capture deletion, job cancellation, generic URL-fetch tools and OAuth out of v1. Header-token support is the first client compatibility gate; clients requiring OAuth discovery are not supported by static tokens alone.

## HTTP and tool contract

- `PACKRAT_MCP_ENABLED=1` enables the exact `/mcp` path on the archive listener by default. `PACKRAT_MCP_HOST` or `PACKRAT_MCP_PORT` moves it to a dedicated listener that serves only `/mcp`. Check Host and Origin against the advertised MCP origin; allow an absent Origin for non-browser clients, but reject a foreign Origin. Require a Bearer token on every request. The token settings page remains on the archive listener and validates against `PACKRAT_BASE_URL`.
- Support JSON-RPC `initialize`, `notifications/initialized`, `ping`, `tools/list` and `tools/call` over POST. Negotiate `2025-03-26` as the sole v1 version; expect `MCP-Protocol-Version: 2025-03-26` on subsequent requests, matching the pinned uMCP transport contract. Reject batches and bound the POST body to 64 KiB, including when there is no `Content-Length`. Return JSON for calls, an empty `202` for valid notifications, and `405` for GET/DELETE; do not issue a session ID. Keep JSON-RPC errors distinct from tool failures (`isError`) and HTTP auth errors.
- Use `tests/mcp.test.ts` as the reproducible HTTP harness. The independent acceptance client was the official TypeScript MCP SDK (`@modelcontextprotocol/sdk` 1.32.2), which negotiated `2025-03-26`. Do not claim support for clients that have not been tested.
- Use explicit input JSON Schemas. Reject invalid arguments, bound result sizes and return one MCP `text` content block with JSON-encoded results, so clients can parse responses without newer structured-output features. Enforce scopes on every `tools/call`; discovery may show all tool names, but it does not grant access.

| Tool | Inputs | Successful result |
| --- | --- | --- |
| `search_captures` | Optional `query`, `tag`, `limit` (default 20, max 50), and `offset` | Bounded metadata rows and next offset. Blank query lists captures. |
| `get_capture` | Positive integer `captureId` | Metadata, note, up to 100 tags with a truncation flag, and available formats. No internal paths or archive bodies. |
| `read_capture_text` | `captureId` | Stored or extracted text up to 32 KiB of UTF-8, plus a `truncated` flag. Make unavailable text distinct from an empty extract. |
| `submit_capture` | HTTP(S) `url` (max 8,192 characters) and optional `idempotencyKey` (max 200) | `jobId`; does not wait for or imply a successful capture. |
| `get_capture_job` | Positive integer `jobId` | Status and `captureId` once available. Return the same not-found error for a missing job or a job owned by another token. |
| `set_capture_note` | `captureId` and required `note` (string or explicit `null`) | Updated note or `null`. Match the existing trim and 10,000-character limit. |
| `add_capture_tag` / `remove_capture_tag` | `captureId` and a single `tag` | Updated tag list (up to 100 tags, plus a truncation flag). Mutate only this capture's tag membership. |

Start with a per-token cap of 10 new submissions per minute and five queued or running jobs. An idempotent retry returns the prior job without charging another slot. A reused key with a different URL fails. Enqueue and record ownership in one SQLite transaction; store the token ID on a job-ownership row, not the secret. Revocation stops further MCP calls but does not cancel already queued captures. None of these limits changes the existing browser or HTTP submission flow.

## What to take from uMCP

| Upstream | Packrat adaptation |
| --- | --- |
| [`umcp.py` / `aioumcp.py`](https://github.com/rcarmo/umcp/tree/f2b3c92b24c36403d76d1914c186bcac6f522e60) | Port JSON-RPC dispatch, lifecycle, tool result/error semantics and discovery tests. Register tools and input schemas explicitly rather than reproducing Python introspection. |
| [`umcp_shared.py`](https://github.com/rcarmo/umcp/blob/f2b3c92b24c36403d76d1914c186bcac6f522e60/umcp_shared.py) | Use the version negotiation and request-local principal model as reference. Pass the principal explicitly to handlers; verify `2025-03-26` and any additional versions against client fixtures. |
| [`umcp_auth.py`](https://github.com/rcarmo/umcp/blob/f2b3c92b24c36403d76d1914c186bcac6f522e60/umcp_auth.py) | Keep Bearer headers, random secrets, hash-only storage, fail-closed auth and per-tool policy. Store token state in SQLite instead of reloading a YAML file. |
| [`docs/STREAMABLE_HTTP.md`](https://github.com/rcarmo/umcp/blob/f2b3c92b24c36403d76d1914c186bcac6f522e60/docs/STREAMABLE_HTTP.md) | Use Bun's HTTP server rather than porting the Python socket parser. Test origin/host checks, media types, request-body limits and ambiguous headers at the real Bun/proxy boundary. |

The [upstream MIT notice](umcp-NOTICE.md) records the source revision. Do not expose a generic OpenAPI adapter: Packrat's HTTP API includes operations outside the proposed MCP scope.

## Separate token administration UI

Put **Access tokens** on its own admin page at `GET /settings/access-tokens`. Use `POST /settings/access-tokens` to create a token and `POST /settings/access-tokens/:id/revoke` to revoke it. Document the direct URL for operators. Keep token links, forms and secrets out of the archive homepage, search results, capture details, and URL submission and bookmarklet flows. Keep archive browsing and submission controls off the token page.

1. Require configured admin credentials for the page and its actions, even when `PACKRAT_AUTH_DISABLED=1` allows anonymous archive use. If no admin credentials are configured, leave the token UI unavailable. The page lists label, scopes, creation date and optional expiry. It never returns a token or hash on a list request.
2. **Add token** accepts a label, optional expiry and scope choices. Default to **Read and search** (`archive:read`). An administrator can separately grant **Submit captures** (`archive:submit`) and **Edit notes and tags** (`archive:annotate`). Generate at least 256 bits of randomness, return the secret once with a Copy button and use `Cache-Control: no-store`. Show the `/mcp` endpoint and the header name without placing the secret in a URL. Never write it to logs, telemetry or local storage.
3. **Revoke** identifies a token by its public ID and asks for confirmation by label. The next request carrying that token must get `401`, no restart required. A failed operation leaves the list unchanged and shows an error. For rotation, create a second token, switch the client, then revoke the old one.
4. Store ID, label, a unique SHA-256 digest of the random secret, granted scopes, creation time, expiry and revocation time in a new SQLite migration. Authenticate every MCP request using the current database state. Missing, invalid, expired or revoked tokens get `401` with a Bearer challenge; a valid token without the required scope gets `403`. Require configured admin authentication, a same-origin request and a CSRF check for every administrative mutation. Require TLS for non-local access and redact `Authorization` at the proxy.

## Implementation and release checks

- [x] **Protocol.** Mounted the opt-in handler in `src/server.ts`. Tested JSON-RPC envelopes, version negotiation, notifications, discovery, methods, host and origin checks, media types and body limits.
- [x] **Tokens and the admin UI.** Added migration 8, the token repository and the separate settings page. Verified one-time display, clipboard copy, persistence, immediate revocation, expiry, CSRF, credential isolation and protection when the archive is public. Verified fresh and existing database migrations.
- [x] **Read and submit.** Tested bounded search and text reads, web and PDF submissions, allowed URLs, queue limits, per-token idempotency, job ownership and scope enforcement. Verified that completed captures become searchable.
- [x] **Annotations.** Tested notes, tag changes, repeats, missing captures, scope enforcement, and cache invalidation for the archive UI and tag filters. No tool can delete a capture.
- [x] **AOT acceptance.** `bun install --frozen-lockfile`, `bun run typecheck`, `make test` (190 passed), and `make build-aot` passed. The ten MCP integration tests also passed against a staged x86-64 binary built in a separate directory and run after that build directory was moved. The independent SDK flow verified issuance, web/PDF submission, job polling, search/read, note/tag updates and revocation (`401`). Basic Auth, the bookmarklet, MHTML, PDF export and byte-exact source PDF storage also passed on that binary.

- [x] **Dedicated listener.** Tested shared and dedicated modes, separate archive and MCP origins, an isolated token settings page, and wildcard-bind validation. On Linux x86-64, the compiled server served the archive at `127.0.0.1:3062` and MCP at `127.0.0.2:3062`. The official SDK completed the full flow on the dedicated interface. The full suite passed 194 tests; 11 MCP tests also passed against the compiled binary.

No release was published. MCP remains off by default. See the [AOT release guide](aot-release.md) before publishing a package or qualifying another platform.
