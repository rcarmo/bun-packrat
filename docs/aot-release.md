# Build and test a Bun AOT release

`make build-aot` compiles the Packrat server with Bun 1.4.5 and stages the Playwright packages it needs at runtime. The release host does not need Bun, Node.js or a source checkout. It still needs compatible Chromium binaries and OS libraries.

## Build and stage

On a Linux x86-64 build host:

```sh
bun --version                                    # 1.4.5
bun install --frozen-lockfile
make package-aot
(cd dist/release && sha256sum --check ./*.sha256)
```

`make package-aot` targets baseline Linux x86-64 and writes a `.tar.gz` and
`.tar.gz.sha256` in `dist/release/`. The package contains the `packrat` binary,
its locked Playwright packages, licences and setup docs. Unpack it on the target
and keep `node_modules/playwright/` and `node_modules/playwright-core/` next to
the executable. `make build-aot` remains available for a native development
build without a release archive.

Chromium is not included in the release tarball. On a provisioning host with
Bun 1.4.5 and the locked checkout, install the matching browser assets into a
separate directory, then copy that directory to the target:

```sh
export PLAYWRIGHT_BROWSERS_PATH="$PWD/dist/browsers"
bun x playwright install chromium chromium-headless-shell
```

Install Chromium's system libraries on the target host (see the [Dockerfile](../Dockerfile) for the Debian package list). Keep the database outside the release directory and back it up before upgrading. Start the server with an absolute browser and database path and the usual [configuration](configuration.md):

```sh
cd /opt/packrat
export PLAYWRIGHT_BROWSERS_PATH=/opt/packrat/browsers
export PACKRAT_DB=/var/lib/packrat/packrat.db
# Provide PACKRAT_AUTH_PASSWORD via the service manager.
exec ./packrat
```

Only the Linux x86-64 release package is qualified. The AOT target builds the server only; the maintenance CLI and standalone migration command remain source-based. The server runs pending migrations on startup. The [release workflow](release.md) checks the AOT package and both Docker architectures before publishing a tagged image.

## Release gate

Run type checking and `make test`, then exercise the staged package on a clean target without the checkout or Bun/Node on `PATH`:

1. Start against an empty database. Check `/api/status`, the homepage and Basic Auth. Repeat startup against a restored copy of an existing database; check integrity and search after migration.
2. Queue a normal public webpage, wait for the job to settle, and fetch its MHTML and rendered PDF. This exercises the Playwright sidecars and Chromium.
3. Queue a public PDF with selectable text, such as the [W3C sample PDF](https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf). Check that its original bytes match the source, that `/api/captures/:id/content/source-pdf-text` returns text, and that search finds that text. A successful capture job alone does not prove extraction worked.
4. Stop the service and verify that Chromium children are gone. Publish a package and checksum per supported target only after its checks pass.

The Linux x86-64 smoke run built from a scratch checkout, moved the build tree out of reach, and started from just the binary and Playwright packages with Chromium provisioned separately. Fresh migrations, homepage, MHTML, PDF export, byte-exact source PDF storage and PDF text search passed. A compiled child-process probe also verified the embedded `--no-orphans` flag. The smoke run did not certify other architectures, test a production archive or publish a release.

The opt-in [MCP server](mcp.md) uses the same executable and adds no Python runtime. For MCP releases, run `PACKRAT_TEST_BINARY=/absolute/path/to/packrat bun test tests/mcp.test.ts` against a staged package, then use a client to create a token, submit and find a capture, edit its note and tags, revoke the token and verify `401`.
