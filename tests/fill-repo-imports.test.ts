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
  account: "account",
  commit: "commit",
};
const now = "2026-12-22T00:00:00.000Z";

const source = {
  "app/main.ts": [
    'import type { Graph } from "@fixture/contract-graph";',
    'import "@fixture/contract-graph/extra";',
    'import "@fixture/contract-graph/private";',
    'import "@fixture/absent";',
    'import "./helper.js";',
    'import "@fixture/unavailable";',
    'import "@fixture/legacy";',
    'import "@fixture/duplicate";',
    'import "@fixture/outside";',
  ].join("\n"),
  "app/helper.ts": "export const helper = 1;",
  "packages/graph/package.json": JSON.stringify({
    name: "@fixture/contract-graph",
    exports: { ".": "./src/graph.ts", "./extra": "./src/extra.ts" },
  }),
  "packages/graph/src/graph.ts": "export interface Graph {}",
  "packages/graph/src/extra.ts": "export const extra = true;",
  "packages/graph/private.ts": "export const hidden = true;",
  "packages/legacy/package.json": JSON.stringify({ name: "@fixture/legacy", main: "src/main.js" }),
  "packages/legacy/src/main.ts": "export {};",
  "packages/one/package.json": JSON.stringify({ name: "@fixture/duplicate" }),
  "packages/one/index.ts": "export {};",
  "packages/two/package.json": JSON.stringify({ name: "@fixture/duplicate" }),
  "packages/two/index.ts": "export {};",
  "packages/outside/package.json": JSON.stringify({ name: "@fixture/outside", exports: "./../elsewhere.ts" }),
  "packages/elsewhere.ts": "export {};",
  "packages/unavailable/package.json": JSON.stringify({ name: "@fixture/unavailable", exports: "./hidden.ts" }),
};

function sourceFiles() {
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
  const imports = batch.intents.flatMap((i) =>
    i.intent === "relation" && i.relationType === "imports" ? [[i.note, i.fromRef, i.toRef, i.evidence.lineStart]] : [],
  );
  assert.deepEqual(imports, [
    ["@fixture/contract-graph", "file:example:app/main.ts", "file:example:packages/graph/src/graph.ts", 1],
    ["@fixture/contract-graph/extra", "file:example:app/main.ts", "file:example:packages/graph/src/extra.ts", 2],
    ["./helper.js", "file:example:app/main.ts", "file:example:app/helper.ts", 5],
    ["@fixture/legacy", "file:example:app/main.ts", "file:example:packages/legacy/src/main.ts", 7],
  ]);
});
