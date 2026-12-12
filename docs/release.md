# Packrat 0.4.0-rc.1 release checklist

The Linux x86-64 AOT package is ready for an opt-in preview. The release tag has not been pushed. Before publishing, run the **Check release artifacts** workflow on the exact candidate commit. Docker builds and TLS smoke tests must pass on both `linux/amd64` and `linux/arm64`.

## Candidate checks

| Check | Result |
| --- | --- |
| Frozen dependencies, type check and full test suite | Passed locally on Bun 1.4.5. |
| Linux x86-64 AOT package | Built for Bun's baseline x86-64 target; verified the SHA-256 checksum and ran MCP integration tests against the unpacked executable. |
| TLS proxy and separate MCP listener | Passed with the unpacked AOT binary: Basic Auth, archive search, scoped MCP calls, Chromium PDF export and token revocation. |
| v0.3.1 upgrade and rollback | Passed using the actual `v0.3.1` source and Bun 1.4.0 with a populated disposable archive. This is not a production-data rehearsal. |
| Native amd64 and arm64 Docker smoke tests | Required by [release CI](../.github/workflows/release-check.yml); not run in the local workspace. |

## Rehearse your deployment

1. Take a consistent backup with the v0.3.1 CLI: `PACKRAT_DB=/path/to/archive.db bun run cli backup /path/to/backup.db`. Run `verify --all` against the backup and record its SHA-256 checksum.
2. Copy the backup to a disposable database and start the candidate against that copy, initially with MCP disabled. Check that migration 8 applies, `PRAGMA integrity_check` returns `ok`, and `PRAGMA foreign_key_check` returns no rows. Compare capture counts, search results, notes and tags, and original MHTML/PDF hashes. Test exports and the configured TLS proxy. Then enable MCP on the intended listener and check issuance, submit/read/annotate, and revocation.
3. Test rollback by starting v0.3.1 against a **fresh copy of the pre-upgrade backup**, not the migrated database. Verify the backup checksum is unchanged. For a live cutover, pause writes before the final backup and plan how to handle any writes accepted after migration if rollback is needed.

The local rehearsal covered compressed MHTML, legacy HTML, a byte-exact source PDF with extracted text, and an existing note and tag. Search, export, SQLite integrity and restoring the original schema all passed. Repeat with representative deployment data before promoting to stable.

## Publish after review

- Run **Check release artifacts** from Actions without a tag to test the commit without publishing. Download its `packrat-linux-x64` artifact and verify the included `.sha256` file. For a local equivalent, use [`make package-aot`](aot-release.md).
- The version in `package.json` must match the release tag. `v0.4.0-rc.1` publishes only the `0.4.0-rc.1` image tag after verification. It never writes `latest`, `0.4` or `0`, and it does not run cleanup. Attach the verified AOT archive and its checksum to a GitHub **prerelease**. Chromium is provisioned separately for AOT installs.
- When the deployment rehearsal and both Docker checks pass, bump to `0.4.0`, rerun the gates and review the stable tag. A stable tag also updates the stable image aliases. Keep MCP opt-in and communicate its limited Streamable HTTP client compatibility.
