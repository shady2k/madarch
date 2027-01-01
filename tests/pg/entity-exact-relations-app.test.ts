import { browserWorkspaceCalls, browserWorkspaceOps as ops } from "../../test-support/browser-workspace-operations.ts";
import {
  defineEntityTestOperation,
  entityTestOperations,
  entityDetailWithEdgesReply,
  type EntityCall,
} from "../../test-support/entity-test-operations.ts";
import { graphRow } from "../../packages/contracts/graph/src/index.ts";
import { z } from "zod";
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { startBrowserServer } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

const catalogDependencies = defineEntityTestOperation(
  "catalog.dependencies",
  z.object({
    groups: z.array(z.object({ areaId: z.string() })).nullish(),
    edges: z.array(z.object({ relationIds: z.array(z.string()) })).nullish(),
  }),
);
const requirementGet = defineEntityTestOperation("requirement.get", entityDetailWithEdgesReply);
const criterionOps = entityTestOperations("acceptance-criterion");
const criterionGet = defineEntityTestOperation("acceptance-criterion.get", graphRow);

async function catalogShowsVerification(call: EntityCall) {
  const overview = await call(catalogDependencies, {});
  const groups = overview.groups ?? [];
  const catalog = await call(catalogDependencies, { expandedGroups: groups.map(({ areaId }) => areaId) });
  const edges = catalog.edges ?? [];
  return edges.some(({ relationIds }) => relationIds.includes("verifies"));
}

async function verificationEdges(call: EntityCall, id: string) {
  const result = await call(requirementGet, { id });
  const incoming = result.incoming;
  return incoming.filter(({ relationType }) => relationType === "verifies");
}

void test("compiled app preserves a criterion and its exact edge through workspace plugin toggling", async () => {
  const server = await startBrowserServer(PG_URL, {}, resolve(".tmp/madarch"));
  const call = browserWorkspaceCalls(server);
  try {
    await call(ops.create, { name: "Exact relations", plugins: ["requirement"] });
    const requirement = await call(ops.requirement.create, {
      requestId: "create-requirement",
      identifier: "FR-VERIFY",
      statement: "Require a saved criterion",
      status: "draft",
    });
    const req = requirement.value.entity.id;
    assert.ok(req, JSON.stringify(requirement));
    await assert.rejects(() => call(criterionOps.list, {}), /404/);
    await call(ops.updatePlugins, { enable: ["acceptance-criterion", "diagram"] });
    const criterion = await call(criterionOps.create, {
      requestId: "create-criterion",
      identifier: "AC-VERIFY",
      statement: "The criterion survives",
      requiredRelations: { verifies: [req] },
    });
    const ac = criterion.value.entity.id;
    assert.ok(ac, JSON.stringify(criterion));
    const edges = await verificationEdges(call, req);
    assert.equal(await catalogShowsVerification(call), true);
    assert.equal(edges.length, 1);
    assert.equal(edges[0]?.fromId, ac);
    await call(ops.updatePlugins, { disable: ["acceptance-criterion"] });
    await assert.rejects(() => call(criterionGet, { id: ac }), /404/);
    assert.equal(await catalogShowsVerification(call), false);
    await call(ops.updatePlugins, { enable: ["acceptance-criterion"] });
    assert.match(JSON.stringify(await call(criterionGet, { id: ac })), /The criterion survives/);
    assert.deepEqual(await verificationEdges(call, req), edges);
    assert.equal(await catalogShowsVerification(call), true);
  } finally {
    await server.stop();
  }
});
