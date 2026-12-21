import assert from "node:assert/strict";
import { test } from "node:test";
import { record } from "../packages/contracts/ui/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { invoke } from "../plugins/interface/web/src/operations-client.ts";
import { clickAction, edge, submitRelation, withAction } from "./entity-form-http-fixture.ts";
import { resolveScope, withOperations } from "./wiki-data-operations.ts";

void test("task relations recover after the transport loses a committed write response", (t) =>
  withOperations([["task", entityTask, createEntityTask({ resolveScope })]], async (dispatch) => {
    await dispatch("task.create", { requestId: "seed-source", id: edge.fromId, title: "Source" });
    await dispatch("task.create", { requestId: "seed-target", id: edge.toId, title: "Target" });
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      const name = new URL(url, "http://localhost").searchParams.get("name")?.replace("entry.", "task.");
      assert.ok(name);
      assert.ok(typeof init.body === "string");
      const result = await dispatch(name, JSON.parse(init.body) as unknown);
      if (name === "task.relation.list") return Response.json({ value: result });
      assert.equal(record(result)?.outcome, "committed");
      throw new DOMException("Response lost", "TimeoutError");
    });
    await verifyLostResponse("relation.link");
    await verifyLostResponse("relation.unlink");
  }));

async function verifyLostResponse(action: "relation.link" | "relation.unlink") {
  let confirmed = false;
  await withAction(
    action,
    invoke,
    async (host) => {
      await submitRelation(host, action);
      assert.equal(confirmed, false);
      await clickAction(host, "Check current state");
      assert.equal(confirmed, true);
    },
    () => {
      confirmed = true;
    },
  );
}

for (const action of ["relation.link", "relation.unlink"] as const) {
  const linking = action === "relation.link";
  void test(`${action} retains its request after failed or inconclusive reads`, async () => {
    const writes: unknown[] = [];
    let reads = 0;
    await withAction(
      action,
      (name, input) => {
        if (name.endsWith(".list")) {
          reads++;
          // A missing list cannot prove absence. A valid list still shows the previous state.
          return Promise.resolve(reads === 1 ? null : { items: linking ? [{ ...edge, toId: "other" }] : [edge] });
        }
        writes.push(input);
        return Promise.resolve({ outcome: writes.length === 1 ? "unknown" : "committed" });
      },
      async (host) => {
        await submitRelation(host, action);
        await clickAction(host, "Check current state");
        assert.equal(writes.length, 1);
        await clickAction(host, "Check current state");
        assert.equal(writes.length, 1);
        await clickAction(host, linking ? "Retry linking" : "Retry unlinking");
        assert.equal(reads, 2);
        assert.equal(writes.length, 2);
        assert.deepEqual(writes[1], writes[0]);
      },
    );
  });
}
