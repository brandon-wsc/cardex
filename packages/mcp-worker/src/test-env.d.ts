// vitest.config.ts injects these via miniflare.bindings; cloudflare:test's
// env is typed Cloudflare.Env, so the test-only keys merge there instead of
// each spec casting env. The worker's own Env (global) is untouched.
declare namespace Cloudflare {
  interface Env {
    TEST_MIGRATIONS: import("@cloudflare/vitest-plugin").D1Migration[];
    SEED_SQL: string;
    CARDEX_SKILL: string;
    MAINTAINER_SKILL: string;
    GUIDE_FILES: Record<string, string>;
    SITE_LINKS_TS: string;
    I18N_EN_TS: string;
    I18N_ZH_TS: string;
    SERVER_JSON: string;
  }
}
