# ADR 0025 — Drop the search_terms rerank arm

- **Date:** 2026-11-27

## Context

A cross-encoder rerank arm (`@cf/baai/bge-reranker-base`) was added on the theory that the refreshed 63-term corpus's clone-cluster crowding was exactly what a cross-encoder could reorder. A prod-faithful evaluation on the shipped pipeline (48 cases, remote Vectorize + Workers AI, evidence in issue #168) measured the arm against fused order:

- Shipped (dense + FTS RRF + rerank): reach@5 0.866, rep@5 0.843, hit@5 0.914, enum coverage 0.563.
- Shipped − rerank: reach 0.886, rep 0.859, hit 0.943, enum 0.504.

The arm is a per-query-type coin flip, not a net gain: it rescues enum/diversity queries (clone families crowd the fused head) but demotes correct answers on point queries — an English-centric model rejudging Cantonese queries against 95%-identical template docs. Every measured miss was in-pool (ranks 7–44); rerank only reorders.

An anchor experiment isolated why it fails. Reranking different input documents showed the cross-encoder needs both a concept anchor (the natural-language `kind` phrase — `registration_required` as one snake_case token is invisible to it) and detail text (pure concept docs collapse same-family rows to noise). Even fully anchored, its rep@5 still lost to fused order: within a clause family, "which card's clause" needs the structured `GATE_FIELDS` and number tokens that a passage-level model cannot weigh.

Architecture settles the residual question. Cardex is agentic RAG — the caller is an agent that follows `sibling_term_ids` pointers, calls `get_term`, and re-queries; intra-family "which card" is the caller's domain reasoning, so the reranker was duplicating a downstream job. The filter role rerankers play in classic RAG (a noisy oversampled pool feeding a one-shot, context-poor LLM) does not exist here: 63 curated terms, compact pointer payloads, and D1 hydration already supply the correctness filter. Cost is real and recurring — the rerank call measured ~0.4–1.2 s median (tail 5.7 s) per request, roughly 50% of `search_terms` latency (issue #157) and 3–4× the cost of a caller follow-up call.

## Considered Options

- **Keep the rerank arm.** Rejected on the measurements above: reach@5 0.866 with the arm vs 0.886 fused-only, a per-query-type coin flip, and ~50% added request latency — and even the fully anchored variant still lost rep@5 to fused order, because intra-family "which card" needs the structured `GATE_FIELDS` and number tokens a passage-level model cannot weigh. The dropped approach's full record is in git history (the deleted rerank ADR); the eval evidence is in issue #168 and [docs/vectorize-rag-research.md](../vectorize-rag-research.md).

## Decision

Remove the rerank arm from `search_terms`. The pipeline is: expand → fuse (dense + lexical RRF) → hydrate → group by gated clause family. The family representative is the member earliest in the fused order. `similarity` stays the dense score. Nothing else in the tool contract changes.

## Consequences

- Enum/concept queries lose the reranker's one demonstrated strength (family ordering under clone crowding; measured −0.06 enum coverage). The fix for that is diversity-side work (family-aware grouping, concept-level documents), not re-adding a relevance reranker.
- `search_terms` drops one metered Workers AI call and ~half its request latency per invocation.
- One fewer degradation path: there is no longer a "rerank arm missing or erroring" row — the fused order is the only order.
- Abstention (13 no-answer eval queries still returning candidates) remains unsolved; reranker scores were measured unable to separate anyway, so nothing is lost there — it is a separate problem.
