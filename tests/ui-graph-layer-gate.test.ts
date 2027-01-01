import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "bun:test";
import { checkUiGraphLayer } from "../gates/ui-graph-layer.ts";

function withFixture(files: Readonly<Record<string, string>>, fn: (root: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ui-graph-gate-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(root, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, "utf8");
    }
    fn(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("rejects legacy .list/.schema/.get endsWith checks in UI layer", () => {
  withFixture(
    {
      "plugins/page/sample/src/model.ts": [
        `export const a = (name: string) => name.endsWith(".list");`,
        `export const b = (name: string) => name.endsWith(".schema");`,
        `export const c = (name: string) => name.endsWith(".get");`,
      ].join("\n"),
    },
    (root) => {
      const rules = checkUiGraphLayer(root).map((v) => v.rule);
      assert.deepEqual(rules, [
        "ui-graph-layer/no-legacy-op-suffix",
        "ui-graph-layer/no-legacy-op-suffix",
        "ui-graph-layer/no-legacy-op-suffix",
      ]);
    },
  );
});

test("rejects hasSchemaAndDetail and .schemaOperation outside allowlist", () => {
  withFixture(
    {
      "plugins/ui/sample/src/binding.ts": [
        "function hasSchemaAndDetail() { return true; }",
        "export const s = (b: { schemaOperation?: string }) => (hasSchemaAndDetail() ? b.schemaOperation : undefined);",
      ].join("\n"),
    },
    (root) => {
      const rules = checkUiGraphLayer(root).map((v) => v.rule);
      assert.deepEqual(rules, [
        "ui-graph-layer/no-legacy-schema-detail",
        "ui-graph-layer/no-legacy-schema-detail",
        "ui-graph-layer/no-schema-operation",
      ]);
    },
  );
});

test("allows entityType and graph.* layer usage", () => {
  withFixture(
    {
      "plugins/page/sample/src/model.ts": [
        "export function listCollections(ops: readonly { entityType?: string; collection?: object }[]) {",
        "  return ops.filter((op) => op.collection !== undefined && op.entityType !== undefined);",
        "}",
      ].join("\n"),
    },
    (root) => {
      assert.deepEqual(checkUiGraphLayer(root), []);
    },
  );
});

test("rejects legacy .list/.schema/.get operations inside entity requiresAll", () => {
  withFixture(
    {
      "plugins/entity/sample/src/index.ts": [
        "export const ext = {",
        `  requiresAll: ["sample.move", "stage.list", "item.schema", "item.get"],`,
        "};",
      ].join("\n"),
    },
    (root) => {
      const rules = checkUiGraphLayer(root).map((v) => v.rule);
      assert.deepEqual(rules, [
        "ui-graph-layer/no-legacy-requires-all",
        "ui-graph-layer/no-legacy-requires-all",
        "ui-graph-layer/no-legacy-requires-all",
      ]);
    },
  );
});

test("allows graph.* operations inside entity requiresAll", () => {
  withFixture(
    {
      "plugins/entity/sample/src/index.ts": [
        "export const ext = {",
        `  requiresAll: ["sample.move", "graph.search", "graph.show"],`,
        "};",
      ].join("\n"),
    },
    (root) => {
      assert.deepEqual(checkUiGraphLayer(root), []);
    },
  );
});

test("rejects direct and template-literal invocations of legacy .list/.schema/.get ops", () => {
  withFixture(
    {
      "plugins/page/sample/src/load.ts": [
        `export const a = (ctx: any, id: string) => ctx.invoke("requirement.get", { id });`,
        `export const b = (invoke: any, type: string) => invoke(\`\${type}.list\`, {});`,
        `export const c = (ctx: any) => ctx.invoke("events.list", {});`,
        `export const d = (ctx: any) => ctx.invoke("connections.list", {});`,
      ].join("\n"),
    },
    (root) => {
      const violations = checkUiGraphLayer(root);
      assert.deepEqual(
        violations.map((v) => v.rule),
        ["ui-graph-layer/no-legacy-invoke", "ui-graph-layer/no-legacy-invoke"],
      );
    },
  );
});
