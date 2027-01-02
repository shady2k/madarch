import assert from "node:assert/strict";
import { test } from "node:test";
import { createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityDiagram, entityDiagram } from "../plugins/entity/diagram/src/index.ts";
import { createEntityDocument, entityDocument } from "../plugins/entity/document/src/index.ts";
import { createEntityRule, entityRule } from "../plugins/entity/rule/src/index.ts";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { defineOperation } from "../packages/contracts/operations/src/index.ts";
import { resolveScope, withOperationsApi } from "./wiki-data-operations.ts";

type DeleteInput = { id: string; expectedVersion: number; requestId: string };

function deleteScenario(prefix: string) {
  return {
    remove: defineOperation<DeleteInput, GraphRow>(`${prefix}.delete`, (raw) => graphRow.parse(raw)),
    get: defineOperation<{ id: string }, GraphRow | null>(`${prefix}.get`, (raw) =>
      raw === null ? null : graphRow.parse(raw),
    ),
  };
}

const options = { resolveScope };
const fixtures = [
  ["adr", entityAdr, createEntityAdr(options)],
  ["diagram", entityDiagram, createEntityDiagram(options)],
  ["document", entityDocument, createEntityDocument(options)],
  ["rule", entityRule, createEntityRule(options)],
] as const;

for (const [prefix, token, plugin] of fixtures) {
  void test(`${prefix}.delete rejects a stale version, then deletes and supports an idempotent retry`, () => {
    const { remove, get } = deleteScenario(prefix);
    const id = `${prefix}-fixture`;
    const entity = { id, entityType: prefix, version: 1 };
    const rows = [{ id: `node:${id}`, fact: { kind: "node", value: entity }, validFrom: "1970-01-01T00:00:00Z" }];
    return withOperationsApi(
      [[prefix, token, plugin]],
      async (api) => {
        const input = { id, expectedVersion: entity.version, requestId: "delete" };
        assert.deepEqual(await remove.call(api, { ...input, expectedVersion: 2, requestId: "stale" }), {
          outcome: "rolled_back",
          conflict: "version",
        });
        assert.equal(graphRow.parse((await get.call(api, { id }))?.["entity"])["id"], id);
        assert.deepEqual(await remove.call(api, input), { outcome: "committed" });
        assert.deepEqual(await remove.call(api, input), { outcome: "committed" });
        assert.equal(await get.call(api, { id }), null);
      },
      rows,
    );
  });
}
