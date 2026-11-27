// The generated AiModels input type for @cf/baai/bge-reranker-base omits
// `query` even though the runtime API requires it (AiError 5006) —
// upstream bug, still open: cloudflare/workerd#5998 (originally fixed
// in workerd#4152 but the wrangler typegen path regressed).
// Augment the interface here instead of editing generated
// worker-configuration.d.ts, which `wrangler types` rewrites.
// Remove once a wrangler bump ships the corrected input type.
declare global {
  interface Ai_Cf_Baai_Bge_Reranker_Base_Input {
    query: string;
  }
}

export {};
