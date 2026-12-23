import assert from "node:assert/strict";
import { test } from "node:test";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityDiagram, entityDiagram } from "../plugins/entity/diagram/src/index.ts";
import { createEntityDocument, entityDocument } from "../plugins/entity/document/src/index.ts";
import { createEntityRule, entityRule } from "../plugins/entity/rule/src/index.ts";
import { resolveScope, withOperations } from "./wiki-data-operations.ts";

const options = { resolveScope };
const fixtures = [
  ["adr", entityAdr, createEntityAdr(options), { title: "Choose", context: "Context", decision: "Proceed" }],
  ["diagram", entityDiagram, createEntityDiagram(options), { title: "Flow", format: "text", content: "A to B" }],
  [
    "document",
    entityDocument,
    createEntityDocument(options),
    { identifier: "DOC-1", kind: "note", title: "Note", content: "Body" },
  ],
  [
    "rule",
    entityRule,
    createEntityRule(options),
    { identifier: "RULE-1", statement: "Rule", rationale: "Reason", status: "active" },
  ],
] as const;

for (const [prefix, token, plugin, fields] of fixtures) {
  void test(`${prefix}.delete rejects a stale version, then deletes and supports an idempotent retry`, () =>
    withOperations([[prefix, token, plugin]], async (invoke) => {
      const { value } = await invoke<{ value: { entity: { id: string; version: number } } }>(`${prefix}.create`, {
        ...fields,
        requestId: "create",
      });
      const { id, version } = value.entity;
      const input = { id, expectedVersion: version, requestId: "delete" };
      assert.deepEqual(
        await invoke(`${prefix}.delete`, { ...input, expectedVersion: version + 1, requestId: "stale" }),
        {
          outcome: "rolled_back",
          conflict: "version",
        },
      );
      assert.ok(await invoke(`${prefix}.get`, { id }));
      assert.deepEqual(await invoke(`${prefix}.delete`, input), { outcome: "committed" });
      assert.deepEqual(await invoke(`${prefix}.delete`, input), { outcome: "committed" });
      assert.equal(await invoke(`${prefix}.get`, { id }), null);
    }));
}
