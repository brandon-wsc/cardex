import { describe, expect, it } from "vitest";
import {
  cardSearchDeps,
  termSearchDeps,
  TERM_SEARCH_MODEL,
} from "./server";

type AiRun = (model: string, input: unknown) => Promise<unknown>;
type IndexQuery = (
  vector: unknown,
  options: { filter?: unknown },
) => Promise<{ matches: { id: string; score: number }[] }>;

const fakeAi = (run: AiRun) => ({ AI: { run } });
const fakeIndex = (query: IndexQuery) => ({ TERMS_INDEX: { query } });

describe("termSearchDeps wiring", () => {
  const fakeEnv = (run: AiRun) => ({
    ...fakeAi(run),
    ...fakeIndex(() =>
      Promise.resolve({ matches: [{ id: "term_a", score: 0.8 }] }),
    ),
  });

  it("fails closed when either binding is missing", () => {
    expect(termSearchDeps({})).toBeNull();
    expect(termSearchDeps(fakeAi(() => Promise.resolve({})))).toBeNull();
    expect(
      termSearchDeps(fakeIndex(() => Promise.resolve({ matches: [] }))),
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

  it("throws when a binding answers without its expected field", async () => {
    const deps = termSearchDeps(fakeEnv(() => Promise.resolve({})));
    await expect(deps!.embed(["x"])).rejects.toThrow();
  });
});

describe("cardSearchDeps wiring", () => {
  it("filters card hits to doc_kind=card but keeps the term arm $ne — pre-0024 term vectors stay evidence-eligible", async () => {
    const filters: unknown[] = [];
    const deps = cardSearchDeps({
      ...fakeAi(() => Promise.resolve({ data: [[0.1, 0.2]] })),
      ...fakeIndex((_vector, options) => {
        filters.push(options.filter);
        return Promise.resolve({ matches: [] });
      }),
    });
    await deps!.queryIndex([0.1, 0.2], 3, "card");
    await deps!.queryIndex([0.1, 0.2], 3, "term");
    expect(filters).toEqual([
      { doc_kind: "card" },
      { doc_kind: { $ne: "card" } },
    ]);
  });
});
