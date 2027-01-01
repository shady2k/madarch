import type { EventLogEntry } from "../packages/contracts/event-log/src/index.ts";
import { graphRow } from "../packages/contracts/graph/src/index.ts";
import assert from "node:assert/strict";
import { test } from "bun:test";
import { clientRoute } from "../plugins/interface/web/src/pairing.ts";
import type { Operations } from "../packages/contracts/operations/src/index.ts";

const origin = "http://127.0.0.1:7823";
const ops: Operations = {
  list: () => [],
  describe: () => undefined,
  invoke: () => Promise.reject(new Error("Unexpected invocation")),
};

test("operation routes require credentials even without pairing configuration", async () => {
  for (const [path, method] of [
    ["/api/operations", "GET"],
    ["/api/operations/invoke", "POST"],
    ["/api/ui/events", "GET"],
  ] as const) {
    const url = new URL(path, origin);
    for (const authorization of [undefined, "Bearer invalid"]) {
      const request = new Request(url, {
        method,
        headers: { origin, "x-madarch-request": "invoke", ...(authorization ? { authorization } : {}) },
      });
      const response = await clientRoute(request, url, {
        origin,
        pairing: undefined,
        ops,
        invoke: () => Promise.resolve(new Response(null, { status: 204 })),
      });
      assert.ok(response instanceof Response);
      assert.equal(response.status, 401);
    }
  }
});

test("operation route 401 responses record anonymous rejections through the auth audit", async () => {
  const entries: EventLogEntry[] = [];
  const url = new URL("/api/operations", origin);
  const request = new Request(url, { method: "GET", headers: { origin } });
  const response = await clientRoute(request, url, {
    origin,
    pairing: undefined,
    ops,
    invoke: () => Promise.resolve(new Response(null, { status: 204 })),
    audit: {
      workspace: () => "ws-1",
      log: {
        append: (items) => {
          entries.push(...items);
          return Promise.resolve();
        },
      },
    },
  });
  assert.ok(response instanceof Response);
  assert.equal(response.status, 401);
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.topic, "auth.request.rejected");
  assert.equal(graphRow.parse(entries[0].payload).count, 1);
});
