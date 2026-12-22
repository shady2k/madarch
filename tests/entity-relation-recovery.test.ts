import assert from "node:assert/strict";
import { test } from "node:test";
import { record } from "../packages/contracts/ui/src/index.ts";
import { createEntityMilestone, entityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { invoke } from "../plugins/interface/web/src/operations-client.ts";
import { act, clickAction, edge, submitRelation, withAction } from "./entity-form-http-fixture.ts";
import { resolveScope, withOperations } from "./wiki-data-operations.ts";

const entityCases = [
  { prefix: "task", token: entityTask, create: createEntityTask, fields: (id: string) => ({ id, title: id }) },
  {
    prefix: "milestone",
    token: entityMilestone,
    create: createEntityMilestone,
    fields: (id: string) => ({ identifier: id, name: id }),
  },
] as const;

for (const { prefix, token, create, fields } of entityCases) {
  void test(`${prefix} relations recover after the transport loses a committed write response`, (t) =>
    withOperations([[prefix, token, create({ resolveScope })]], async (dispatch) => {
      const ids = await Promise.all(
        [edge.fromId, edge.toId].map(async (id) => {
          const result = await dispatch<CreatedEntity>(`${prefix}.create`, { requestId: `seed-${id}`, ...fields(id) });
          return result.value.entity.id;
        }),
      );
      const [fromId, toId] = ids;
      assert.ok(fromId && toId);
      const relation = { ...edge, fromId, toId };
      t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        const name = new URL(url, "http://localhost").searchParams.get("name")?.replace("entry.", `${prefix}.`);
        assert.ok(name);
        assert.ok(typeof init.body === "string");
        const result = await dispatch(name, JSON.parse(init.body) as unknown);
        if (name === `${prefix}.get`) return Response.json({ value: result });
        assert.equal(record(result)?.outcome, "committed");
        throw new DOMException("Response lost", "TimeoutError");
      });
      await verifyLostResponse("relation.link", relation);
      await verifyLostResponse("relation.unlink", relation);
    }));
}

type CreatedEntity = { value: { entity: { id: string } } };

async function verifyLostResponse(action: "relation.link" | "relation.unlink", relation: typeof edge) {
  let confirmed = false;
  let settled = Promise.resolve<unknown>(undefined);
  const transport: typeof invoke = (...args) => {
    const response = invoke(...args);
    settled = response.catch(() => undefined);
    return response;
  };
  const flush = () =>
    act(async () => {
      await settled;
    });
  await withAction(
    action,
    transport,
    async (host) => {
      await submitRelation(host, action, relation.toId);
      await flush();
      assert.equal(confirmed, false);
      await clickAction(host, "Check current state");
      await flush();
      assert.equal(confirmed, true);
    },
    () => {
      confirmed = true;
    },
    relation,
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
        if (name === "entry.get") {
          reads++;
          // Missing edge fields cannot prove absence. A valid read still shows the previous state.
          const outgoing = linking ? [{ ...edge, toId: "other" }] : [edge];
          return Promise.resolve(reads === 1 ? { outgoing } : { outgoing, incoming: [] });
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
