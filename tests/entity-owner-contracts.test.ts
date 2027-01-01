import type { GraphValue } from "../packages/contracts/graph/src/index.ts";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkEntityOwnerContracts } from "../gates/entity-owner-contracts.ts";

void test("entity keyEdge gate requires both contract declarations and skips optional owners", () => {
  const root = mkdtempSync(path.join(tmpdir(), "entity-owner-contracts-"));
  const child = path.join(root, "plugins/entity/child");
  const owner = path.join(root, "plugins/entity/owner");
  const contract = { name: "entity.owner", version: "1.0.0" };
  const write = (dir: string, madarch: GraphValue) => {
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ madarch }));
  };
  const messages = () => checkEntityOwnerContracts(root).map(({ message }) => message);
  try {
    mkdirSync(child, { recursive: true });
    mkdirSync(owner, { recursive: true });
    writeFileSync(path.join(child, "edge.ts"), 'export const keyEdge = { target: "owner" } as const;');
    writeFileSync(
      path.join(child, "schema.ts"),
      `import { keyEdge } from "./edge.ts";
      export const schema = { keyEdge };
      export const optional = { keyEdge: { target: "uninstalled", optional: true } } as const;`,
    );
    write(child, { id: "child" });
    write(owner, { id: "owner", provides: [contract] });
    assert.deepEqual(messages(), ["Missing madarch.requires entity.owner@1.0.0"]);
    write(child, { id: "child", requires: [contract] });
    write(owner, { id: "owner" });
    assert.deepEqual(messages(), ["Owner owner is missing madarch.provides entity.owner@1.0.0"]);
    write(owner, { id: "owner", provides: [contract] });
    assert.deepEqual(messages(), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
