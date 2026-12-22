import assert from "node:assert/strict";
import { test } from "node:test";
import { buildRepoBatch } from "../plugins/fill/repo/src/builder.ts";
import { sha256Hex } from "../plugins/fill/repo/src/git.ts";

const kinds = {
  repository: "repository",
  directory: "directory",
  file: "file",
  module: "module",
  symbol: "symbol",
  person: "person",
};
const now = "2026-12-22T00:00:00.000Z";

function sourceFiles() {
  const source = {
    "app/main.ts": [
      'import type { Graph } from "@fixture/contract-graph";',
      'import "@fixture/contract-graph/extra";',
      'import "@fixture/contract-graph/private";',
      'import "@fixture/absent";',
      'import "./helper.js";',
      'import "@fixture/unavailable";',
    ].join("\n"),
    "app/helper.ts": "export const helper = 1;",
    "packages/graph/package.json": JSON.stringify({
      name: "@fixture/contract-graph",
      exports: { ".": "./src/graph.ts", "./extra": "./src/extra.ts" },
    }),
    "packages/graph/src/graph.ts": "export interface Graph {}",
    "packages/graph/src/extra.ts": "export const extra = true;",
    "packages/graph/private.ts": "export const hidden = true;",
    "packages/unavailable/package.json": JSON.stringify({ name: "@fixture/unavailable", exports: "./hidden.ts" }),
  };
  return Object.entries(source).map(([path, content]) => ({
    path,
    content,
    bytes: Buffer.byteLength(content),
    digest: sha256Hex(content),
    binary: false,
  }));
}

void test("repo fill links workspace exports and relative imports without inventing external file targets", () => {
  const files = sourceFiles();
  const batch = buildRepoBatch(
    { name: "example", commitSha: "example-sha", defaultBranch: null, url: null, files, commits: [] },
    kinds,
    { moduleFolder: "module-folder" },
    now,
    now,
    new AbortController().signal,
  );
  const imports = batch.intents.flatMap((i) =>
    i.intent === "relation" && i.relationType === "imports" ? [[i.note, i.fromRef, i.toRef, i.evidence.lineStart]] : [],
  );
  assert.deepEqual(imports, [
    ["@fixture/contract-graph", "file:example:app/main.ts", "file:example:packages/graph/src/graph.ts", 1],
    ["@fixture/contract-graph/extra", "file:example:app/main.ts", "file:example:packages/graph/src/extra.ts", 2],
    ["./helper.js", "file:example:app/main.ts", "file:example:app/helper.ts", 5],
  ]);
});
