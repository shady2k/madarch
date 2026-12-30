import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { startBrowserServer } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

async function catalogShowsVerification(call: Awaited<ReturnType<typeof startBrowserServer>>["invoke"]) {
  const overview = await call("catalog.dependencies", {});
  const groups = (overview.groups ?? []) as readonly { areaId: string }[];
  const catalog = await call("catalog.dependencies", { expandedGroups: groups.map(({ areaId }) => areaId) });
  const edges = (catalog.edges ?? []) as readonly { relationIds: readonly string[] }[];
  return edges.some(({ relationIds }) => relationIds.includes("verifies"));
}

async function verificationEdges(call: Awaited<ReturnType<typeof startBrowserServer>>["invoke"], id: string) {
  const result = await call("requirement.get", { id });
  const incoming = (result.incoming ?? []) as readonly { relationType: string; fromId: string }[];
  return incoming.filter(({ relationType }) => relationType === "verifies");
}

void test("compiled app preserves a criterion and its exact edge through workspace plugin toggling", async () => {
  const server = await startBrowserServer(PG_URL, {}, resolve(".tmp/madarch"));
  const call = server.invoke.bind(server);
  try {
    await call("workspace.create", { name: "Exact relations", plugins: ["requirement"] });
    const requirement = await call("requirement.create", {
      requestId: "create-requirement",
      identifier: "FR-VERIFY",
      statement: "Require a saved criterion",
      status: "draft",
    });
    const req = (requirement.value as { entity?: { id?: string } } | undefined)?.entity?.id;
    assert.ok(req, JSON.stringify(requirement));
    await assert.rejects(() => call("acceptance-criterion.list", {}), /404/);
    await call("workspace.update-plugins", { enable: ["acceptance-criterion", "diagram"] });
    const criterion = await call("acceptance-criterion.create", {
      requestId: "create-criterion",
      identifier: "AC-VERIFY",
      statement: "The criterion survives",
      requiredRelations: { verifies: [req] },
    });
    const ac = (criterion.value as { entity?: { id?: string } } | undefined)?.entity?.id;
    assert.ok(ac, JSON.stringify(criterion));
    const edges = await verificationEdges(call, req);
    assert.equal(await catalogShowsVerification(call), true);
    assert.equal(edges.length, 1);
    assert.equal(edges[0]?.fromId, ac);
    await call("workspace.update-plugins", { disable: ["acceptance-criterion"] });
    await assert.rejects(() => call("acceptance-criterion.get", { id: ac }), /404/);
    assert.equal(await catalogShowsVerification(call), false);
    await call("workspace.update-plugins", { enable: ["acceptance-criterion"] });
    assert.match(JSON.stringify(await call("acceptance-criterion.get", { id: ac })), /The criterion survives/);
    assert.deepEqual(await verificationEdges(call, req), edges);
    assert.equal(await catalogShowsVerification(call), true);
  } finally {
    await server.stop();
  }
});
