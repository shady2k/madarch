import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequestId, invokeFormWrite, record } from "../packages/contracts/ui/src/index.ts";
import { invoke } from "../plugins/interface/web/src/operations-client.ts";
import { createEntityTask, entityTask } from "../plugins/entity/task/src/index.ts";
import { checkCreate } from "../plugins/view/collection/src/check-create.ts";
import { buildCreateInput, parseEntitySchema } from "../plugins/view/collection/src/schema-form.ts";
import { resolveScope, withOperations } from "./wiki-data-operations.ts";
import {
  act,
  click,
  clickAction,
  edge,
  fill,
  submitRelation,
  withAction,
  type Action,
} from "./entity-form-http-fixture.ts";

async function exerciseWrite(action: Action, ids: Set<string>) {
  const calls: [string, unknown][] = [];
  await withAction(
    action,
    (name, input) => {
      calls.push([name, input]);
      return Promise.resolve({ outcome: "committed" });
    },
    async (host) => {
      if (action !== "relation.unlink")
        await act(() => {
          fill(host, "input", action === "relation.link" ? "target" : "Draft");
        });
      await act(() => {
        click(host, action === "relation.unlink" ? "li button" : undefined);
      });
      assert.equal(calls.length, 1);
      const call = calls.at(0);
      assert.ok(call);
      assert.equal(call[0], `entry.${action}`);
      const id = record(call[1])?.requestId;
      assert.ok(typeof id === "string" && id.length > 0 && !ids.has(id));
      ids.add(id);
    },
  );
}
void test("all four write actions send distinct request IDs without randomUUID", async (t) => {
  const source = globalThis.crypto;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  assert.ok(descriptor);
  t.after(() => {
    Object.defineProperty(globalThis, "crypto", descriptor);
  });
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: { getRandomValues: source.getRandomValues.bind(source), randomUUID: undefined },
  });
  const ids = new Set<string>();
  for (const action of ["create", "update", "relation.link", "relation.unlink"] as const) {
    await exerciseWrite(action, ids);
  }
  Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
  const fallback = Array.from({ length: 16 }, createRequestId);
  assert.equal(new Set(fallback).size, fallback.length);
});

for (const action of ["create", "update"] as const) {
  void test(`${action} allows correcting an HTTP 422 without checking the write outcome`, async (t) => {
    const writes: unknown[] = [];
    const fetch = t.mock.method(globalThis, "fetch", (_url: unknown, init?: RequestInit) => {
      assert.ok(typeof init?.body === "string");
      writes.push(JSON.parse(init.body));
      const reply =
        writes.length === 1 ? new Response(null, { status: 422 }) : Response.json({ value: { outcome: "committed" } });
      return Promise.resolve(reply);
    });
    await withAction(action, invoke, async (host) => {
      await act(() => {
        fill(host, "input", "Invalid");
      });
      await act(() => {
        click(host);
      });
      assert.match(host.textContent, /failed to (create|update)/i);
      assert.doesNotMatch(host.textContent, /check current state/i);
      await act(() => {
        fill(host, "input", "Corrected");
      });
      await act(() => {
        click(host);
      });
      assert.equal(fetch.mock.callCount(), 2);
      const [first, second] = writes.map(record);
      assert.ok(first?.requestId && second?.requestId);
      assert.notEqual(first.requestId, second.requestId);
      assert.equal(action === "create" ? second.title : record(second.patch)?.title, "Corrected");
    });
  });
}

void test("only definite client refusals permit changing an unreconciled request", async () => {
  const fail = (status: number) => invokeFormWrite(() => Promise.reject(Object.assign(new Error(), { status })));
  for (const status of [400, 403, 404, 415, 422]) assert.equal(await fail(status), "rejected");
  for (const status of [408, 500, 502, 504]) assert.equal(await fail(status), "unknown");
  assert.equal(await invokeFormWrite(() => Promise.resolve({ entity: {} })), "unknown");
});

void test("task creation reconciles the submitted ID even when an unrelated task has the same title", () =>
  withOperations([["task", entityTask, createEntityTask({ resolveScope })]], async (dispatch) => {
    const schema = parseEntitySchema("task", await dispatch("task.schema", {}));
    const input = buildCreateInput(schema, { title: "Same title" });
    const context = {
      invoke: dispatch,
      signal: new AbortController().signal,
      operations: [
        {
          name: "task.list",
          owner: "task",
          description: "",
          collection: {
            space: "Tasks",
            label: "Tasks",
            columns: ["title"],
            detail: { operation: "task.get", idField: "id", inputField: "id", entityField: "entity" },
          },
        },
      ],
    };
    await dispatch("task.create", { requestId: "other", id: "unrelated", title: "Same title" });
    assert.equal(await checkCreate(context, schema, input), "create-absent");
    await dispatch("task.create", input);
    assert.equal(await checkCreate(context, schema, input), "create-present");
  }));

function relationResponse(value: string | number | null) {
  if (typeof value === "number") return Promise.resolve(new Response(null, { status: value }));
  if (value === "timeout") return Promise.reject(new DOMException("Timed out", "TimeoutError"));
  return Promise.resolve(Response.json({ value: value === null ? null : { outcome: value } }));
}

function assertDistinctRelationRetry(writes: unknown[], linking: boolean) {
  const [first, second] = writes.map(record);
  assert.ok(first?.requestId && second?.requestId);
  assert.notEqual(first.requestId, second.requestId);
  if (linking) assert.equal(second.toId, "corrected");
}

for (const action of ["relation.link", "relation.unlink"] as const) {
  const linking = action === "relation.link";
  async function verifyReadOrRetry(host: HTMLElement, rejected: boolean, writes: unknown[], reads: unknown[]) {
    if (rejected) {
      await submitRelation(host, action, "corrected");
      assert.equal(reads.length, 0);
      assert.equal(writes.length, 2);
      assertDistinctRelationRetry(writes, linking);
      return;
    }
    await clickAction(host, "Check current state");
    assert.deepEqual(reads, [{ entityId: edge.fromId, direction: "out", relationType: edge.relationType }]);
    assert.equal(writes.length, 1);
  }
  for (const initial of [null, "unknown", "rolled_back", 422, 503, "timeout"] as const) {
    void test(`${action} handles ${String(initial)} without treating it as committed`, async (t) => {
      const writes: unknown[] = [];
      const reads: unknown[] = [];
      const rejected = initial === 422 || initial === "rolled_back";
      let committed = 0;
      t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => {
        assert.ok(typeof init.body === "string");
        const payload: unknown = JSON.parse(init.body);
        if (url.endsWith("entry.relation.list")) {
          reads.push(payload);
          return Promise.resolve(Response.json({ value: { items: linking ? [edge] : [] } }));
        }
        assert.ok(url.endsWith(`entry.${action}`));
        writes.push(payload);
        return writes.length === 1 ? relationResponse(initial) : relationResponse("committed");
      });
      await withAction(
        action,
        invoke,
        async (host) => {
          await submitRelation(host, action);
          assert.equal(committed, 0);
          assert.equal(writes.length, 1);
          if (linking) assert.equal(host.querySelector("input")?.value, edge.toId);
          await verifyReadOrRetry(host, rejected, writes, reads);
          assert.equal(committed, 1);
          if (linking) assert.equal(host.querySelector("input")?.value, "");
        },
        () => {
          committed++;
        },
      );
    });
  }
}
