# MCP and access tokens

Packrat can serve MCP on the archive listener or bind it to a separate network interface. MCP is off by default. It runs in the Bun server or the [AOT executable](aot-release.md); neither needs a separate process.

## Enable and connect

1. Set `PACKRAT_MCP_ENABLED=1`, configure `PACKRAT_AUTH_PASSWORD`, and set `PACKRAT_BASE_URL` to the exact public HTTP(S) origin, including any non-default port. Restart Packrat. For Docker Compose, these are also available as environment overrides.
2. Open `/settings/access-tokens` on that origin and sign in with the Packrat admin credentials. This page is separate from the archive and bookmarklet. It requires credentials even if `PACKRAT_AUTH_DISABLED=1` allows anonymous archive use.
3. Create a token with just the permissions the client needs. Copy the secret when shown; the list will not show it again. Expiry dates are inclusive through the selected UTC day.
4. Configure the client for **Streamable HTTP** at the endpoint shown on the token page. Set its `Authorization` header to `Bearer <access-token>`. Do not put the token in the URL or in a shell command that will be saved in history.

Use HTTPS outside loopback. A reverse proxy must preserve the public `Host` and `Origin`, forward `Authorization` and `MCP-Protocol-Version`, and redact credentials in logs. Packrat rejects foreign origins and does not provide cross-origin browser CORS. A native client or a local client-side proxy that can set Bearer headers can connect directly.

The endpoint negotiates MCP `2025-03-26`, uses JSON over POST, and expects `MCP-Protocol-Version: 2025-03-26` after initialization. It does not expose SSE, sessions, or OAuth discovery. The release smoke check used the official TypeScript MCP SDK (`@modelcontextprotocol/sdk` 1.32.2).

## Bind MCP separately

Set `PACKRAT_MCP_HOST` to the address of the interface you want to use. `PACKRAT_MCP_PORT` chooses its port and defaults to `3048` when omitted. If only the port is set, MCP binds to loopback (`127.0.0.1`). For example, with a private interface at `192.168.10.5` and a TLS reverse proxy at `mcp.example.com`:

```sh
export PACKRAT_MCP_ENABLED=1
export PACKRAT_MCP_HOST=192.168.10.5
export PACKRAT_MCP_PORT=3048
export PACKRAT_MCP_BASE_URL=https://mcp.example.com
```

`PACKRAT_MCP_BASE_URL` sets the advertised origin and the expected MCP `Host` and `Origin`. It defaults to the dedicated bind address and port; set it explicitly behind a proxy or when binding to `0.0.0.0` or `::`. The archive and token UI still use `PACKRAT_BASE_URL`. In dedicated mode, the archive listener no longer serves `/mcp`, and the MCP listener serves no archive or admin routes.

If the archive binds all interfaces, use a different port for MCP. To reuse the same port, bind the archive and MCP to distinct non-wildcard addresses. Docker Compose passes through the MCP settings but does not publish an extra port automatically. To reach the dedicated listener from outside the container, either proxy it on the container network or add a Compose port mapping, such as `127.0.0.1:3048:3048` for a host-local proxy. In that case bind MCP to a reachable address inside the container (for example `0.0.0.0`) and set its public origin.

## Permissions

| Permission | Tools |
| --- | --- |
| **Read and search** (`archive:read`) | `search_captures`, `get_capture`, `read_capture_text`. |
| **Submit captures** (`archive:submit`) | `submit_capture`, `get_capture_job`. |
| **Edit notes and tags** (`archive:annotate`) | `set_capture_note`, `add_capture_tag`, `remove_capture_tag`. |

Search lists successful captures and accepts a query, tag and pagination. Text reads return at most 32 KiB of stored text, not raw HTML or PDF bytes. Tag lists return at most 100 entries with a truncation flag. Pass `null` to `set_capture_note` to clear it. Tag changes affect only the selected capture. No MCP tool deletes captures or cancels jobs.

Submission returns a job ID; poll `get_capture_job` with the same token until it finishes. Submit accepts an optional client-generated idempotency key. A repeat with the same URL returns the same job; a different URL under the same key is rejected. Each token can submit up to 10 new URLs per minute and have at most five jobs queued or running. These limits do not change bookmarklet or HTTP API submissions.

MCP returns `401` for missing, expired or revoked tokens and `403` for missing permissions. The archive HTTP API still uses its existing Basic Auth policy; an MCP token does not log the client into it. If archive authentication is deliberately disabled, those archive routes remain public regardless of MCP scopes.

To rotate a token, issue a replacement, switch the client, then revoke the old one. Revocation applies to the next MCP request and does not cancel jobs already accepted. Packrat stores token digests and permission metadata in SQLite, not token secrets.
