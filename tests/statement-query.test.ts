import assert from "node:assert/strict";
import { test } from "node:test";
import type { Query } from "../packages/contracts/graph/src/index.ts";
import { page } from "../plugins/entity/statement/src/queries.ts";

void test("thin statement pages never query graph edges", async () => {
  const queries: Query[] = [];
  const signal = new AbortController().signal;
  const out = await page(
    {
      graph: {
        apply: () => Promise.resolve({ outcome: "committed" } as const),
        read: (_scope, query) => {
          queries.push(query);
          const node = { id: "statement-1", entityType: "statement", page: "home", name: "fixture", order: 1 };
          return Promise.resolve({ items: [{ kind: "node", value: node }] });
        },
      },
      scope: { graphId: "graph", subject: "fixture", revision: "1" },
      signal,
      context: { principal: { id: "fixture" }, workspaceId: "graph", revision: "1", opaque: null, signal },
      now: () => "2026-01-01T00:00:00Z",
    },
    { page: "home", includeRelations: false },
  );
  assert.equal(out.items.length, 1);
  assert.equal(queries.length, 1);
  assert.equal(queries[0]?.edgeEndpointId, undefined);
});
