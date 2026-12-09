import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { SERVER_VERSION } from "./server";

// Release posture lives in two hand-updated constants (ADR 0038): the
// site's `VERSION` (llms.txt status, server-card.json, footer copy) and
// the Worker's `SERVER_VERSION` (MCP initialize handshake). Nothing
// else ties them together — a bump that edits one file and misses the
// other has a discovery surface advertising a stale release.
describe("release version stays in sync across site and worker", () => {
  it("site VERSION matches the SERVER_VERSION advertised on initialize", () => {
    const siteVersion =
      env.SITE_LINKS_TS.match(/^export const VERSION = "([^"]+)"/m)?.[1];
    expect(
      siteVersion,
      "site VERSION export not found in packages/site/src/data/links.ts",
    ).toBeTruthy();
    expect(siteVersion).toBe(SERVER_VERSION);
  });
});
