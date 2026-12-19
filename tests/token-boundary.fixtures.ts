import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkTokenBoundary } from "../gates/token-boundary.ts";

const graph = "packages/contracts/graph/src/index.ts";
const operations = "packages/contracts/operations/src/index.ts";
const renderer = "plugins/renderer/example/src/index.ts";
const consumer = "plugins/data/example/src/index.ts";

function writeViolations(write: (file: string, content: string) => void): void {
  write(
    renderer,
    `import type { Graph } from "../../../../${graph}";
     export { operations } from "../../../../${operations}";
     export type GraphAlias = import("../../../../${graph}").Graph;
     export const direct = { name: "graph.v1" };`,
  );
  write(
    consumer,
    `import type { Graph } from "../../../../${graph}";
     export { graph } from "../../../../${graph}";
     const tokenName = "graph.v1";
     export const duplicate = { ["name"]: tokenName };
     export const concatenated = { name: "graph" + ".v1" };`,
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
    write(graph, 'export interface Graph {}\nexport const graph = { name: "graph.v1" };');
    write(operations, 'export const operations = { name: "operations.v1" };');
    write(renderer, 'export const renderer = { name: "renderer.example.v1" };');
    write(
      consumer,
      `import { graph } from "../../../../${graph}";
       export { graph } from "../../../../${graph}";
       export type { Graph } from "../../../../${graph}";
       export const local = graph;`,
    );
    assert.deepEqual(checkTokenBoundary(root), []);

    writeViolations(write);
    const violations = checkTokenBoundary(root);
    assert.deepEqual(
      violations.map(({ rule, file, line }) => [rule, file, line]),
      [
        ["G2/renderer-no-graph", renderer, 1],
        ["G2/renderer-no-graph", renderer, 2],
        ["G2/renderer-no-graph", renderer, 3],
        ["G2/no-token-copy", consumer, 4],
        ["G2/no-token-copy", consumer, 5],
        ["G2/no-token-copy", renderer, 4],
      ],
    );
    assert.ok(violations.every(({ severity }) => severity !== "warn"));
    console.log("Renderer graph access and token ownership fixtures passed");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
