import assert from "node:assert/strict";
import { spyOn, test } from "bun:test";
import { createDescriptorsLoader } from "../plugins/interface/web/src/operations-client.ts";

test("uses graph type presentation for authorized collection routes", async () => {
  const collection = { space: "Work", label: "Old label", columns: ["title"] };
  const descriptors = [{ name: "graph.types" }, { name: "sample.list", entityType: "sample", collection }];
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
                { type: "hidden", collection },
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
        ...descriptors[1],
        entityKind: "test.sample",
        collection: { ...collection, label: "From type registry" },
      },
    ]);
  } finally {
    fetchSpy.mockRestore();
  }
});
