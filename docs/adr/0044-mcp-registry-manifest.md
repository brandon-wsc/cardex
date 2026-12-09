# 0044 — MCP registry manifest at the repo root

- **Date:** 2026-12-09

## Context

TapClause's machine-readable discovery already covers the server card (`/.well-known/mcp/server-card.json`, [ADR 0038](./0038-geo-discovery-and-guide-pages.md)), `/llms.txt`, `/llms-full.txt`, and `/skill.md`. MCP registries and directories read a registry server manifest (`server.json`) to list and deep-link remote servers; one shipped at the repo root — name `com.tapclause/tapclause`, one streamable-http remote at `https://tapclause.com/mcp` — but without a locked record, and nothing tied its `"version"` to the release line, so a bump could leave the registry stale.

## Decision

The root `server.json` is a hand-maintained registry manifest pinned to the registry server schema by its `$schema` line, carrying one streamable-http remote. Its `"version"` is a release claim: every bump moves it with `SERVER_VERSION`, and `release-sync.test.ts` fails if it drifts — the test reads it via the same source-string binding pattern the site files use. The remaining fields (`name`, `title`, `description`, `repository`) are registry-specific prose and are not generated from `links.ts`.

## Consequences

- A release bump touches `server.json` alongside `SERVER_VERSION`, the site `VERSION`, and the i18n FAQ answers; the `release-sync` guard fails the build on any miss.
- Registries and directories can list the server without probing `/mcp`; the manifest stays advisory — the contract lives in the PRD tables and the initialize handshake.
- Hard Boundary 1 is unchanged: the manifest describes the endpoint, never ranks cards.
