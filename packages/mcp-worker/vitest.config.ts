import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const migrations = await readD1Migrations(
  fileURLToPath(new URL("./migrations", import.meta.url)),
);
const seedSql = readFileSync(
  new URL("./test/seed.sql", import.meta.url),
  "utf8",
)
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("--"))
  .join("\n");

const cardexSkill = readFileSync(
  new URL("../../skills/tapclause/SKILL.md", import.meta.url),
  "utf8",
);
const maintainerSkill = readFileSync(
  new URL("../../skills/tapclause-maintainer/SKILL.md", import.meta.url),
  "utf8",
);
const referencesDir = fileURLToPath(
  new URL("../../skills/tapclause/references", import.meta.url),
);
const siteLinksTs = readFileSync(
  new URL("../../packages/site/src/data/links.ts", import.meta.url),
  "utf8",
);
const i18nEnTs = readFileSync(
  new URL("../../packages/site/src/i18n/en.ts", import.meta.url),
  "utf8",
);
const i18nZhHkTs = readFileSync(
  new URL("../../packages/site/src/i18n/zh-HK.ts", import.meta.url),
  "utf8",
);
const serverJson = readFileSync(
  new URL("../../server.json", import.meta.url),
  "utf8",
);
const guideFiles = Object.fromEntries(
  readdirSync(referencesDir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => [
      f.slice(0, -3),
      readFileSync(`${referencesDir}/${f}`, "utf8"),
    ]),
);

export default defineConfig({
  test: {
    coverage: {
      // istanbul: the workerd pool has no V8 inspector. Emit only the
      // JSON the CRAP report joins against (scripts/crap-report.mjs).
      provider: "istanbul",
      reporter: ["json"],
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/demo.ts", "src/smoke.ts"],
    },
  },
  plugins: [
    {
      name: "md-as-text",
      transform(code, id) {
        if (!id.endsWith(".md")) return null;
        return { code: `export default ${JSON.stringify(code)};`, map: null };
      },
    },
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Vectorize has no local simulator, so its wrangler binding would
      // otherwise start a remote proxy session needing CLOUDFLARE_API_TOKEN
      // — unavailable in CI and pointless here: search_terms tests inject
      // fakes and never touch the real bindings (ADR 0014).
      remoteBindings: false,
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: migrations,
          SEED_SQL: seedSql,
          CARDEX_SKILL: cardexSkill,
          MAINTAINER_SKILL: maintainerSkill,
          GUIDE_FILES: guideFiles,
          SITE_LINKS_TS: siteLinksTs,
          I18N_EN_TS: i18nEnTs,
          I18N_ZH_TS: i18nZhHkTs,
          SERVER_JSON: serverJson,
        },
      },
    }),
  ],
});
