import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RULES,
  dismissedFingerprints,
  filterFindings,
  isExempted,
  planIssueActions,
} from "./sweep.mjs";

test("ERR-SWALLOW rule excludes post-commit best-effort derived-state refreshes", () => {
  const rule = RULES.find((r) => r.id === "ERR-SWALLOW");
  assert.ok(rule);
  assert.match(rule.text, /best-effort/i);
  assert.match(rule.text, /rebuildDerivedState/);
});

test("isExempted honors inline audit-allow and sweep-allow markers without crossing blank lines", () => {
  const source = [
    "function release() {",
    "  return db.run()",
    "    // audit-allow(ERR-03): best-effort cleanup",
    "    .catch((e) => {",
    "      console.error(e);",
    "    });",
    "}",
    "",
    "function other() {",
    "  return db.run().catch(() => null);",
    "}",
    "",
    "// sweep-allow(AUTH-OPEN): documented exception",
    "function check() { return true; }",
  ].join("\n");

  assert.equal(isExempted(source, "ERR-SWALLOW", 5), true);
  assert.equal(isExempted(source, "ERR-GUARD", 5), false);
  assert.equal(isExempted(source, "ERR-SWALLOW", 10), false);
  assert.equal(isExempted(source, "AUTH-OPEN", 14), true);
  assert.equal(isExempted(source, "ERR-SWALLOW", 2), true);
});

test("filterFindings drops low-confidence and exempted findings", () => {
  const source = "// audit-allow(ERR-01): ok\n.catch(() => null);";
  const items = [
    { file: "a.ts", fp: "111111111111", source, f: { rule: "ERR-SWALLOW", line: 2, confidence: 0.9 } },
    { file: "b.ts", fp: "222222222222", source: "x()", f: { rule: "ERR-SWALLOW", line: 1, confidence: 0.3 } },
    { file: "c.ts", fp: "333333333333", source: "x()", f: { rule: "AUTH-OPEN", line: 1, confidence: 0.6 } },
    { file: "d.ts", fp: "444444444444", source: "x()", f: { rule: "AUTH-OPEN", line: 1 } },
  ];
  const { kept, skipped } = filterFindings(items, 0.5);
  assert.deepEqual(kept.map((x) => x.fp), ["333333333333"]);
  assert.deepEqual(
    skipped.map((x) => [x.fp, x.reason]),
    [
      ["111111111111", "exempted"],
      ["222222222222", "confidence<0.5"],
      ["444444444444", "confidence<0.5"],
    ],
  );
});

test("dismissedFingerprints suppresses not_planned closures but not completed closures", () => {
  const dismissed = dismissedFingerprints([
    { state_reason: "not_planned", body: "sweep-fp: aaaaaaaaaaaa" },
    { state_reason: "completed", body: "sweep-fp: bbbbbbbbbbbb" },
    { state_reason: "not_planned", body: "no fingerprint" },
  ]);
  assert.equal(dismissed.has("aaaaaaaaaaaa"), true);
  assert.equal(dismissed.has("bbbbbbbbbbbb"), false);
});

test("planIssueActions skips open and dismissed fingerprints and closes resolved open issues", () => {
  const open = new Map([
    ["111111111111", { number: 10 }],
    ["999999999999", { number: 11 }],
  ]);
  const dismissed = new Set(["222222222222"]);
  const findings = [
    { fp: "111111111111" },
    { fp: "222222222222" },
    { fp: "333333333333" },
  ];
  const { toFile, toClose } = planIssueActions({
    findings,
    open,
    dismissed,
    maxIssues: 5,
    fullRun: true,
  });
  assert.deepEqual(toFile.map((x) => x.fp), ["333333333333"]);
  assert.deepEqual(toClose.map((x) => x.number), [11]);
});
