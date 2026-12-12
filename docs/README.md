# bun-packrat documentation

These documents describe Packrat and its capture, storage and index-cache behaviour. The [release checklist](release.md) records the current release candidate and its verification status.

## Use and operate Packrat

- [Deployment](deployment.md) — run Packrat with Docker or Bun.
- [AOT release](aot-release.md) — build, package and test the compiled server.
- [Configuration](configuration.md) — environment variables and defaults.
- [HTTP API](api.md) — capture, search, reading, source-PDF, status, job and tag routes.
- [MCP and access tokens](mcp.md) — connect a client and grant scoped access.
- [Command-line interface](cli.md) — capture, import, search, export, backup and verification commands.
- [Operations](operations.md) — persistence, backup, restore, queue recovery and security controls.
- [Testing](testing.md) — type checking, test commands and test coverage.

## Understand or change Packrat

- [Architecture](architecture.md) — storage model, component boundaries and capture flow.
- [MCP implementation](mcp-plan.md) — protocol and tool contracts, upstream provenance and release checks.
- [Product requirements](PRD.md) — requirements, acceptance criteria and ArchiveBox migration design.
- [Implementation and release plan](PLAN.md) — completed v0.3.0 storage work and v0.3.1 homepage-latency work, with release and production evidence.
