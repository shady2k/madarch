import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkEntityRuntimeBoundary } from "../gates/entity-runtime-boundary.ts";

const write = (root: string, file: string, content: string): void => {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
};

function seedSchemas(root: string): void {
  write(
    root,
    "plugins/entity/widget/src/schema.ts",
    `export const schema = {
      prefix: "widget",
      catalogId: "acme.widget",
      kind: "acme.widget",
      relations: {
        out: ["linksTo", "acme.widget-slot"],
        in: ["depends_on"],
        keyOnly: ["acme.widget-slot"],
        endpoints: { "acme.widget-slot": [["widget"], ["slot", "pin"]] },
      },
    } as const;`,
  );
  write(
    root,
    "plugins/entity/task/src/spec.ts",
    `export const TASK_RULE = {
      prefix: "task",
      entityType: "task",
      kind: "work.task",
      relations: { out: ["implements"], in: ["decides"] },
    } as const;`,
  );
}

function checkPositive(root: string): void {
  write(
    root,
    "packages/entity-runtime/src/relations.ts",
    `import type { Graph } from "@madarch/contract-graph";
    export function validate(schema: { prefix: string; relations: { out: readonly string[]; in: readonly string[] } }, type: string, from: string, to: string, g: Graph) {
      if (!g || from === to) throw new Error("Invalid relation endpoints");
      const ok = from === schema.prefix && schema.relations.out.includes(type);
      const token = \`entity.\${schema.prefix}.v1\`;
      const pluginId = \`system.entity.\${schema.prefix}\`;
      return { ok, token, pluginId, op: "relation.link", message: "Missing graph.v1" };
    }`,
  );
  assert.deepEqual(checkEntityRuntimeBoundary(root), []);
}

function checkNegative(root: string): void {
  write(
    root,
    "packages/entity-runtime/src/relations.ts",
    `const part = "acme.";
    const joined = "code" + ".contains";
    const arr = ["work", "task"].join(".");
    const obj = { ref: "decides" };
    export const table = {
      "acme.widget-slot": [["widget"], ["pin"]],
      task: true,
    };
    export const keys = new Set(["linksTo", joined, arr, obj.ref]);
    export const tpl = (x: string) => \`\${part}\${x}\`;
    export const dyn = (x: string) => \`code.\${x}\`;
    export const re = /^code\\.reads-table$/;
    export const undeclared = "container.contains-component";`,
  );
  const violations = checkEntityRuntimeBoundary(root);
  assert.ok(violations.length >= 10, `Expected >=10 violations, got ${String(violations.length)}`);
  assert.ok(violations.every((v) => v.rule === "G2/entity-runtime-no-domain-rule" && v.severity !== "warn"));
  const joinedMsgs = violations.map((v) => v.message).join("\n");
  for (const expected of [
    "acme.widget-slot",
    "widget",
    "pin",
    "task",
    "linksTo",
    "code.contains",
    "work.task",
    "decides",
    "code.",
    "container.contains-component",
  ]) {
    assert.ok(joinedMsgs.includes(expected), `Missing violation for ${expected}:\n${joinedMsgs}`);
  }
}

export function runEntityRuntimeBoundaryFixtures(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-entity-runtime-boundary-"));
  try {
    seedSchemas(root);
    checkPositive(root);
    checkNegative(root);
    console.log("Entity runtime boundary fixtures passed");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
