import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { SERVER_VERSION } from "./server";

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
