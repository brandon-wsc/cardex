import { describe, expect, it } from "vitest";
import {
  cardSearchDeps,
  termSearchDeps,
  TERM_RERANK_MODEL,
  TERM_SEARCH_MODEL,
} from "./server";

describe("termSearchDeps wiring", () => {
  const fakeEnv = (run: (model: string, input: unknown) => Promise<unknown>) =>
    ({
      AI: { run },
      TERMS_INDEX: {
        query: () =>
          Promise.resolve({ matches: [{ id: "term_a", score: 0.8 }] }),
      },
    }) as unknown as Env;

  it("fails closed when either binding is missing", () => {
    expect(termSearchDeps({} as Env)).toBeNull();
    expect(
      termSearchDeps({ AI: { run: () => Promise.resolve({}) } } as unknown as Env),
    ).toBeNull();
    expect(
      termSearchDeps({
        TERMS_INDEX: { query: () => Promise.resolve({ matches: [] }) },
      } as unknown as Env),
    ).toBeNull();
  });

  it("wires embed and queryIndex onto the bound model and index", async () => {
    const run = (model: string, input: unknown) => {
      expect(model).toBe(TERM_SEARCH_MODEL);
      expect(input).toEqual({ text: ["dim sum"] });
      return Promise.resolve({ data: [[0.1, 0.2]] });
    };
    const deps = termSearchDeps(fakeEnv(run));
    expect(await deps!.embed(["dim sum"])).toEqual([[0.1, 0.2]]);
    expect(await deps!.queryIndex([0.1, 0.2], 3)).toEqual([
      { id: "term_a", score: 0.8 },
    ]);
  });

  it("maps rerank response ids back to doc positions, missing ones to -Infinity", async () => {
    const run = (model: string, input: unknown) => {
      expect(model).toBe(TERM_RERANK_MODEL);
      expect(input).toEqual({
        query: "annual fee",
        contexts: [{ text: "d0" }, { text: "d1" }, { text: "d2" }],
      });
      return Promise.resolve({
        response: [
          { id: 1, score: 0.9 },
          { id: 0, score: 0.2 },
          { id: 2 },
        ],
      });
    };
    const deps = termSearchDeps(fakeEnv(run));
    expect(await deps!.rerank?.("annual fee", ["d0", "d1", "d2"])).toEqual([
      0.2, 0.9, -Infinity,
    ]);
  });

  it("throws when a binding answers without its expected field", async () => {
    const deps = termSearchDeps(fakeEnv(() => Promise.resolve({})));
    await expect(deps!.embed(["x"])).rejects.toThrow();
    await expect(deps!.rerank?.("q", ["d0"])).rejects.toThrow();
  });
});

describe("cardSearchDeps wiring", () => {
  it("filters card hits to doc_kind=card but keeps the term arm $ne — pre-0024 term vectors stay evidence-eligible", async () => {
    const filters: unknown[] = [];
    const env = {
      AI: { run: () => Promise.resolve({ data: [[0.1, 0.2]] }) },
      TERMS_INDEX: {
        query: (_v: unknown, opts: { filter: unknown }) => {
          filters.push(opts.filter);
          return Promise.resolve({ matches: [] });
        },
      },
    } as unknown as Env;
    const deps = cardSearchDeps(env);
    await deps!.queryIndex([0.1, 0.2], 3, "card");
    await deps!.queryIndex([0.1, 0.2], 3, "term");
    expect(filters).toEqual([
      { doc_kind: "card" },
      { doc_kind: { $ne: "card" } },
    ]);
  });
});
