import assert from "node:assert/strict";
import { test } from "bun:test";
import type { FillEntityIntent } from "../packages/contracts/fill/src/index.ts";
import type { GraphRow, Justification } from "../packages/contracts/graph/src/index.ts";
import { bodyOf, collectGroundingInvalidations, verifySourceRow } from "../plugins/data/graph/src/grounding.ts";
import { buildRepoBatch } from "../plugins/fill/repo/src/builder.ts";
import { sha256Hex } from "../plugins/fill/repo/src/git.ts";
import { groundingTransaction } from "../test-support/grounding-fixtures.ts";

const now = "2026-12-22T00:00:00.000Z";
const commitSha = "a".repeat(40);

function index(content: string, path = "src/index.ts") {
  const kinds = {
    repository: "repository",
    directory: "directory",
    file: "file",
    module: "module",
    symbol: "symbol",
    account: "account",
    commit: "commit",
  };
  const batch = buildRepoBatch(
    {
      name: "example",
      commitSha,
      defaultBranch: null,
      url: null,
      files: [{ path, content, bytes: Buffer.byteLength(content), digest: sha256Hex(content), binary: false }],
      commits: [],
    },
    kinds,
    {
      moduleFolder: "module-folder",
      contains: "contains",
      imports: "imports",
      authoredBy: "authoredBy",
      commit: "commit",
    },
    now,
    now,
    new AbortController().signal,
  );
  return batch.intents.filter(
    (intent): intent is FillEntityIntent => intent.intent === "entity" && intent.entityKind === kinds.symbol,
  );
}

function assertSpan(symbol: FillEntityIntent, start: number, end: number, code: string) {
  assert.deepEqual([symbol.evidence.lineStart, symbol.evidence.lineEnd], [start, end]);
  assert.deepEqual([symbol.fields.line_start, symbol.fields.line_end], [start, end]);
  assert.equal(symbol.fields.code, code);
}

const multilineDeclarations = [
  "// export const commented = true;",
  "export const query = `select '{'",
  "export const inside = }",
  "`;",
  "export let handler =",
  "  () => ({ value: /}/ });",
  "type Result =",
  '  | "ok"',
  '  | "error"',
  "export abstract class Example extends",
  "  Base<Result> {",
  '  method() { return "{"; }',
  "}",
  "async function run(",
  "  example: Example,",
  ") {",
  "  return example.method();",
  "}",
];

test("repo fill extracts complete top-level TS declarations and ignores declaration-like text", () => {
  const symbols = index(multilineDeclarations.join("\r\n"));
  assert.deepEqual(
    symbols.map(({ fields }) => [fields.name, fields.symbol_kind, fields.exported, fields.abstract]),
    [
      ["query", "const", true, false],
      ["handler", "const", true, false],
      ["Result", "type", false, false],
      ["Example", "class", true, true],
      ["run", "function", false, false],
    ],
  );
  const spans = [
    [2, 4],
    [5, 6],
    [7, 9],
    [10, 13],
    [14, 18],
  ] as const;
  for (const [i, [start, end]] of spans.entries()) {
    const symbol = symbols[i];
    assert.ok(symbol);
    assertSpan(symbol, start, end, multilineDeclarations.slice(start - 1, end).join("\n"));
  }
});

test("repo fill parses JSX and counts only Git newlines in source locators", () => {
  const lines = [
    "export const view = (",
    '  <section title="}">{"{"}</section>',
    ");",
    "export let label = `one\u2028two`;",
    "export const next = 1;",
  ];
  const symbols = index(lines.join("\n"), "src/main.jsx");
  assert.deepEqual(
    symbols.map(({ fields }) => fields.name),
    ["view", "label", "next"],
  );
  const [view, label, next] = symbols;
  assert.ok(view && label && next);
  assertSpan(view, 1, 3, lines.slice(0, 3).join("\n"));
  assertSpan(label, 4, 4, lines.slice(3, 4).join("\n"));
  assertSpan(next, 5, 5, lines.slice(4).join("\n"));
});

function node(id: string, fields: GraphRow): Justification {
  return { id: `node:${id}`, validFrom: now, fact: { kind: "node", value: { id, ...fields } } };
}

test("stored declarations support exact evidence around the former line and character limits", async () => {
  const textAtLineLimit = ["export const query = `", ...Array<string>(98).fill("line"), "`;"].join("\n");
  const textOverLineLimit = textAtLineLimit.replace("\n`;", "\nlast\n`;");
  const prefix = "export let query = `";
  const textAtCharLimit = prefix + "x".repeat(8000 - prefix.length - 2) + "`;";
  const textOverCharLimit = prefix + "x".repeat(9000) + "`;";
  for (const code of [textAtLineLimit, textOverLineLimit, textAtCharLimit, textOverCharLimit]) {
    const [symbol] = index(`// heading\n${code}\n// after\n`);
    assert.ok(symbol);
    assertSpan(symbol, 2, 1 + code.split("\n").length, code);
    const source = node("symbol", {
      entityType: "symbol",
      fillMode: "deterministic",
      ...symbol.fields,
      evidence: symbol.evidence,
    });
    const citation = { ...symbol.evidence, digest: sha256Hex(code) };
    assert.equal((await verifySourceRow(source, citation))?.sourceDigest, citation.digest);
    for (const wrong of [
      { commitSha: "b".repeat(40) },
      { path: "src/other.ts" },
      { lineEnd: citation.lineEnd + 1 },
      { digest: sha256Hex(code.slice(0, -1)) },
    ]) {
      assert.equal(await verifySourceRow(source, { ...citation, ...wrong }), undefined);
    }
  }
});

test("refreshing a symbol's source revision or revoking it invalidates dependent grounding", async () => {
  const [symbol] = index("export const query =\n  `select 1`;");
  assert.ok(symbol);
  const fields = { entityType: "symbol", fillMode: "deterministic", ...symbol.fields, evidence: symbol.evidence };
  const before = node("symbol", fields);
  const statement = node("statement", {
    entityType: "statement",
    version: 1,
    acceptance: "accepted",
    freshness: "fresh",
  });
  const edge: Justification = {
    id: "edge:grounding",
    validFrom: now,
    fact: {
      kind: "edge",
      value: { id: "grounding", fromId: "statement", toId: "symbol", relationType: "grounded-in", active: true },
    },
  };
  const updated = node("symbol", { ...fields, evidence: { ...symbol.evidence, commitSha: "b".repeat(40) } });
  const revoked = { ...before, revokedAt: now };
  for (const [change, reason] of [
    [updated, "source_changed"],
    [revoked, "source_revoked"],
  ] as const) {
    const invalidated = await collectGroundingInvalidations(
      groundingTransaction([change, statement, edge]),
      [change],
      new Map([[before.id, before]]),
      undefined,
      Date.parse(now) + 1000,
    );
    const stale = invalidated.find(({ id }) => id === statement.id);
    assert.ok(stale);
    assert.equal(bodyOf(stale).freshness, "stale");
    assert.equal(bodyOf(stale).staleReason, reason);
  }
});
