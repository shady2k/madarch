import assert from "node:assert/strict";
import { test } from "node:test";
import { readKeyEdge, resolvePathGroups } from "../plugins/view/collection/src/path-groups.ts";
import { projectionCapabilities, viewOptions } from "../plugins/view/collection/src/projection.ts";

void test("path projection requires a declared path field", () => {
  for (const path of ["missing", "size", 5]) {
    assert.deepEqual(
      viewOptions(
        projectionCapabilities("entry", {
          fieldRules: { size: { type: "integer" } },
          pathProjection: { path, measures: ["size"] },
        }),
      ),
      ["list"],
    );
  }
});

void test("a rejected owner lookup keeps groups from the other owners", async () => {
  const key = readKeyEdge({ side: "from", target: "repository", relationType: "file-owner" });
  assert.ok(key);
  assert.deepEqual(key, { side: "from", target: "repository", relationType: "file-owner" });
  assert.equal(readKeyEdge({ ...key, side: "wrong" }), undefined);
  assert.equal(readKeyEdge({ ...key, relationType: null }), undefined);
  const calls: unknown[] = [];
  const rows = [{ id: "one", title: "First" }, { id: "denied" }, { id: "two", title: "Second" }];
  const result = await resolvePathGroups(
    {
      signal: new AbortController().signal,
      invoke: (name, input) => {
        assert.equal(name, "repository.get");
        calls.push(input);
        if (typeof input !== "object" || !input || !("id" in input)) throw new Error("Expected an ID");
        if (input.id === "denied") return Promise.reject(new Error("Denied"));
        return Promise.resolve({
          incoming: [
            { relationType: "file-owner", fromId: `file-${String(input.id)}` },
            { relationType: "different", fromId: "unrelated" },
          ],
        });
      },
    },
    key,
    rows,
    { operation: "repository.get", inputField: "id", idField: "id" },
  );
  assert.deepEqual(calls, [{ id: "one" }, { id: "denied" }, { id: "two" }]);
  assert.equal(result.incomplete, true);
  assert.deepEqual(
    [...result.groups],
    [
      ["file-one", { id: "one", label: "First" }],
      ["file-two", { id: "two", label: "Second" }],
    ],
  );
});
