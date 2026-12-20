import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkTokenBoundary } from "../gates/token-boundary.ts";

const sdk = "packages/plugin-api/src/index.ts";
const graph = "packages/contracts/graph/src/index.ts";
const operations = "packages/contracts/operations/src/index.ts";
const renderer = "plugins/renderer/example/src/index.ts";
const standalone = "plugins/renderer/example/src/local.ts";
const consumer = "plugins/data/example/src/index.ts";

function writeCopies(write: (file: string, content: string) => void): number[] {
  const header = [
    `import { graph } from "../../../../${graph}";`,
    `export type { Graph } from "../../../../${graph}";`,
    `import type { ServiceToken } from "../../../../${sdk}";`,
    'const prefix = "graph" as string;',
    'const joined = "graph" + ".v1";',
    "const name = joined;",
    "const cycleA: string = cycleB;",
    "const cycleB: string = cycleA;",
    "export const unresolved = { name: cycleA };",
  ];
  const copies = [
    "export const member = { name: graph.name };",
    "export const spread = { ...graph };",
    "export const template = { name: `${prefix}.v1` };",
    'export const computed = { ["name"]: joined };',
    "export const asserted = { name: joined as string };",
    'export const parens = { name: ("graph" + ".v1") };',
    'export const checked = { name: ("graph.v1" satisfies string) };',
    'export const cast = { name: <string>"graph.v1" };',
    "export const shorthand = { name };",
    'export const getter = { get name() { return "graph.v1"; } };',
    'export class Field { readonly name = "graph.v1"; }',
    'export class Getter { get name() { return "graph.v1"; } }',
    'export const unversioned = { name: "operations" };',
    'export const own: ServiceToken<unknown> = { name: "unversioned" };',
    'export const ownCopy = { name: "unversioned" } satisfies ServiceToken<unknown>;',
  ];
  write(consumer, [...header, ...copies].join("\n"));
  return copies.map((_, index) => header.length + index + 1);
}

function checkViolations(root: string, write: (file: string, content: string) => void): void {
  write(
    renderer,
    `import type { Graph } from "../../../../${graph}";
     export { operations } from "../../../../${operations}";
     export type GraphAlias = import("../../../../${graph}").Graph;
     export const direct = { name: "graph.v1" };`,
  );
  write(standalone, 'const family = "graph";\nexport const privateToken = { name: `${family}.v1` };');
  const consumerLines = writeCopies(write);
  const violations = checkTokenBoundary(root);
  assert.deepEqual(
    violations.map(({ rule, file, line }) => [rule, file, line]),
    [
      ["G2/renderer-no-graph", renderer, 1],
      ["G2/renderer-no-graph", renderer, 2],
      ["G2/renderer-no-graph", renderer, 3],
      ...consumerLines.slice(0, 12).map((line) => ["G2/no-token-copy", consumer, line]),
      ["G2/no-token-copy", renderer, 4],
      ["G2/no-token-copy", standalone, 2],
      ...consumerLines.slice(12).map((line) => ["G2/no-token-copy", consumer, line]),
    ],
  );
  assert.ok(violations.every(({ severity }) => severity !== "warn"));
}

function writeValid(write: (file: string, content: string) => void): void {
  write(sdk, "export type ServiceToken<T> = { readonly name: string; readonly type?: T };");
  write(
    graph,
    `import type { ServiceToken } from "../../../../${sdk}";
     export interface Graph {}
     export const graph: ServiceToken<Graph> = { name: "graph.v1" };`,
  );
  write(
    operations,
    `import type { ServiceToken } from "../../../../${sdk}";
     export const operations: ServiceToken<unknown> = { name: "operations" };`,
  );
  write(renderer, 'export const metadata = { name: "foo.v1" };');
  write(
    consumer,
    `import { graph } from "../../../../${graph}";
     export { graph } from "../../../../${graph}";
     export type { Graph } from "../../../../${graph}";
     export const local = graph;
     export const metadata = { name: "foo.v1" };`,
  );
}

export function runTokenBoundaryFixtures(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-token-boundary-"));
  function write(file: string, content: string): void {
    const destination = path.join(root, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, content);
  }
  try {
    writeValid(write);
    assert.deepEqual(checkTokenBoundary(root), []);
    checkViolations(root, write);
    console.log("Renderer graph access and token ownership fixtures passed");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
