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
        approval: undefined,
        ops,
        invoke: () => Promise.resolve(new Response(null, { status: 204 })),
      });
      assert.ok(response instanceof Response);
      assert.equal(response.status, 401);
    }
  }
});
