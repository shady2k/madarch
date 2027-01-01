import assert from "node:assert/strict";
import { spyOn, test } from "bun:test";
import { createDescriptorsLoader } from "../plugins/interface/web/src/operations-client.ts";

test("uses graph type presentation for authorized collection routes", async () => {
  const collection = { space: "Work", label: "Old label", columns: ["title"] };
  const descriptors = [{ name: "graph.types" }];
  const mockFetch = (input: RequestInfo | URL) => {
    const response =
      typeof input === "string" && input.startsWith("/api/operations/invoke")
        ? {
            value: {
              types: [
                {
                  type: "sample",
                  entityKind: "test.sample",
                  collection: { ...collection, label: "From type registry" },
                },
                { type: "hidden" },
              ],
            },
          }
        : descriptors;
    return Promise.resolve(Response.json(response));
  };
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(mockFetch, { preconnect: fetch.preconnect }),
  );
  try {
    assert.deepEqual(await createDescriptorsLoader()(), [
      descriptors[0],
      {
        name: "sample.list",
        owner: "sample",
        description: "From type registry",
        entityType: "sample",
        entityKind: "test.sample",
        collection: { ...collection, label: "From type registry" },
      },
    ]);
  } finally {
    fetchSpy.mockRestore();
  }
});

test("does not cache incomplete descriptors when graph.types fails and retries on next call", async () => {
  const collection = { space: "Work", label: "Requirements", columns: ["title"] };
  const descriptors = [{ name: "graph.types" }];
  let calls = 0;
  const mockFetch = (input: RequestInfo | URL) => {
    if (typeof input === "string" && input.startsWith("/api/operations/invoke")) {
      calls += 1;
      if (calls === 1) return Promise.resolve(Response.json({ error: "timeout" }, { status: 503 }));
      return Promise.resolve(
        Response.json({
          value: { types: [{ type: "requirement", entityKind: "requirement", collection }] },
        }),
      );
    }
    return Promise.resolve(Response.json(descriptors));
  };
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(mockFetch, { preconnect: fetch.preconnect }),
  );
  try {
    const load = createDescriptorsLoader();
    await assert.rejects(() => load());
    const retried = await load();
    assert.equal(calls, 2);
    assert.equal(retried.length, 2);
    assert.equal(retried[1]?.entityType, "requirement");
  } finally {
    fetchSpy.mockRestore();
  }
});
