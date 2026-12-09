import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { SERVER_VERSION } from "./server";

describe("release version stays in sync across every claim site", () => {
  it("site VERSION matches the SERVER_VERSION advertised on initialize", () => {
    const siteVersion =
      env.SITE_LINKS_TS.match(/^export const VERSION = "([^"]+)"/m)?.[1];
    expect(
      siteVersion,
      "site VERSION export not found in packages/site/src/data/links.ts",
    ).toBeTruthy();
    expect(siteVersion).toBe(SERVER_VERSION);
  });

  it.each([
    ["en", env.I18N_EN_TS],
    ["zh-HK", env.I18N_ZH_TS],
  ])("%s site copy cites no release version other than the current one", (_, copy) => {
    for (const cited of copy.matchAll(/(?<![.\w])v?(\d+\.\d+\.\d+)/g)) {
      expect(cited[1]).toBe(SERVER_VERSION);
    }
  });

  it("registry manifest version matches the SERVER_VERSION advertised on initialize", () => {
    const manifestVersion = JSON.parse(env.SERVER_JSON).version;
    expect(manifestVersion, "version not found in server.json").toBeTruthy();
    expect(manifestVersion).toBe(SERVER_VERSION);
  });
});
