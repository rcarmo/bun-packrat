# Configuration

Packrat reads configuration from environment variables when the process starts. Docker deployments can put the same variables in `config/.env`.

| Variable | Default | Meaning |
|---|---:|---|
| `PACKRAT_DB` | `./data/packrat.db` | SQLite database path. Docker sets `/data/packrat.db`. |
| `HOST` | `0.0.0.0` | HTTP bind address. |
| `PORT` | `3047` | HTTP port, from 1 to 65535. |
| `PACKRAT_BASE_URL` | `http://localhost:3047` | Public service URL used in CLI output and the bookmarklet. Must be the public HTTP(S) origin when MCP is enabled. |
| `PLAYWRIGHT_BROWSERS_PATH` | `/workspace/bin/pw-browsers` | Playwright browser directory. Docker sets `/browsers`. |
| `PACKRAT_CAPTURE_TIMEOUT_MS` | `60000` | Browser navigation and operation timeout in milliseconds. |
| `PACKRAT_MAX_CONCURRENT_CAPTURES` | `2` | Parallel capture workers, from 1 to 16. |
| `PACKRAT_MAX_PAGE_BYTES` | `20971520` | Maximum accepted uncompressed MHTML size: 20 MiB. Larger snapshots trigger the fixed image fallback. |
| `PACKRAT_MAX_ASSET_BYTES` | `5242880` | Maximum asset size for the legacy HTML inliner: 5 MB. |
| `PACKRAT_MAX_PDF_BYTES` | `104857600` | Maximum direct source-PDF download: 100 MB. |
| `PACKRAT_PDF_EXTRACTION_TIMEOUT_MS` | `60000` | PDF.js extraction worker timeout in milliseconds. |
| `PACKRAT_MAX_PDF_PAGES` | `1000` | Maximum pages processed during PDF text extraction. |
| `PACKRAT_MAX_PDF_TEXT_BYTES` | `10485760` | Maximum extracted PDF text retained: 10 MB of UTF-8. |
| `PACKRAT_HTML_COMPRESSION` | `auto` | Attempt zstd and store it only when smaller. Readers support existing `none`, `gzip` and `zstd` rows. |
| `PACKRAT_FRESHNESS_SECONDS` | `86400` | Reuse interval for a successful capture. `0` disables reuse. |
| `PACKRAT_CAPTURE_WAIT_UNTIL` | `networkidle` | Best-effort readiness state: `load`, `domcontentloaded`, `networkidle` or `commit`. |
| `PACKRAT_CAPTURE_SETTLING_MS` | `1000` | Delay after readiness and before scrolling, from 0 to 60000 ms. |
| `PACKRAT_AUTH_USER` | `packrat` | HTTP Basic authentication username. |
| `PACKRAT_AUTH_PASSWORD` | unset | Required password unless authentication is disabled. |
| `PACKRAT_AUTH_DISABLED` | `0` | Set to `1` to allow anonymous access to the archive UI and HTTP API. This does not bypass MCP or token administration authentication. |
| `PACKRAT_MCP_ENABLED` | `0` | Set to `1` to enable the [MCP endpoint and token administration](mcp.md). |
| `PACKRAT_MCP_HOST` | unset | IP address or hostname for a dedicated MCP listener. Setting this or `PACKRAT_MCP_PORT` moves `/mcp` off the archive listener. Defaults to `127.0.0.1` if only the port is set. |
| `PACKRAT_MCP_PORT` | unset | Dedicated MCP port, 1–65535. Defaults to `3048` if only `PACKRAT_MCP_HOST` is set. |
| `PACKRAT_MCP_BASE_URL` | derived | Public HTTP(S) origin for MCP. Defaults to the dedicated bind address and port, or `PACKRAT_BASE_URL` on the shared listener. Required for a wildcard dedicated bind. |
| `PUID` | process default | Docker entry-point user ID. Set it in the Compose environment. |
| `PGID` | process default | Docker entry-point group ID. Set it in the Compose environment. |

## Homepage cache

The default homepage cache has no environment setting and no time-to-live. Packrat caches only an unfiltered `/` response, warms it after startup and capture settlement, and invalidates it after archive mutations. Any query parameter bypasses the resident entry, including search, filters, pagination and bookmarklet-prefilled `archive` values. Responses still send `Cache-Control: no-store`.

## Capture readiness

The primary document must reach `DOMContentLoaded`. A configured `load` or `networkidle` wait is then bounded to 10 seconds. Timeout produces a capture warning and processing continues from the parsed document.

`PACKRAT_CAPTURE_TIMEOUT_MS` applies to required navigation and browser operations. DNS resolution is bounded to ten seconds. Each queued capture also has a process watchdog set to the larger of five minutes or four times the configured capture timeout.

## Authentication

Startup requires `PACKRAT_AUTH_PASSWORD` unless `PACKRAT_AUTH_DISABLED=1`. The archive UI and HTTP API share the Basic Auth policy. If enabled, `/mcp` requires a scoped Bearer token and `/settings/access-tokens` requires configured Basic credentials even when the archive is public.

Browser-originated archive mutations must be same-origin. The HTTP API also accepts mutations from command-line clients without `Origin` and `Sec-Fetch-Site` headers. Token administration requires a same-origin form with a CSRF token.

## Source PDFs

When the primary response is a PDF, Packrat stores its byte-exact content after applying `PACKRAT_MAX_PDF_BYTES`. PDF.js extraction runs in an isolated worker and applies the extraction timeout, page and text limits independently. A valid PDF remains stored if extraction times out, is encrypted, is image-only or otherwise fails.

## Oversized MHTML

Packrat compares `PACKRAT_MAX_PAGE_BYTES` with the uncompressed Chromium MHTML. Snapshots within the limit keep their image bytes unchanged. An oversized snapshot triggers two fixed passes:

1. embedded JPEG, PNG and WebP parts become WebP quality 75 when that encoding is smaller;
2. if the rebuilt snapshot remains oversized, eligible parts become greyscale WebP quality 75 when smaller.

The first rebuilt MHTML within the limit becomes the snapshot. Packrat discards the oversized original and rejected candidates. If neither pass fits, the capture fails. SVG, GIF and non-image MIME parts are unchanged.

## Storage compression

`PACKRAT_HTML_COMPRESSION=auto` attempts `Bun.zstdCompress()` for every accepted web or imported HTML body. Packrat stores zstd only when it is smaller than the canonical bytes; otherwise it stores `none`. Readers and verification accept `none`, `gzip` and `zstd` permanently for existing mixed data.

`html_size`, the page limit and `content_hash` always describe the uncompressed canonical bytes. Storage compression has no browser compatibility effect because Packrat decompresses a BLOB before rendering or download.
