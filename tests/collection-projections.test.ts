import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildTree,
  projectionCapabilities,
  relationInput,
  tileSpan,
  viewOptions,
} from "../plugins/view/collection/src/projection.ts";
import { readRows } from "../plugins/view/collection/src/use-collection.ts";
import { readSequence } from "../plugins/ui/sequence-view/src/data.ts";

void test("an unfamiliar schema selects every supported projection by field capability", () => {
  const caps = projectionCapabilities("unfamiliar", {
    fieldRules: {
      lane: { type: "text", values: ["open", "closed"] },
      path: { type: "path" },
      bytes: { type: "bigint" },
    },
    listRelationFilter: { target: "relatedTo", alias: "belongsTo" },
  });
  assert.deepEqual(viewOptions(caps), ["list", "board", "tree", "treemap"]);
  assert.deepEqual(
    caps.columns.map(({ name }) => name),
    ["lane"],
  );
  assert.deepEqual(
    caps.measures.map(({ name }) => name),
    ["bytes"],
  );
  assert.deepEqual(relationInput(caps.relationKey, " parent "), { belongsTo: "parent" });
  assert.deepEqual(viewOptions(projectionCapabilities("task", {})), ["list"]);
});

void test("each page receives the relation filter and all 1012 records enter the folder hierarchy", async () => {
  const related = Array.from({ length: 1012 }, (_, i) => ({
    id: String(i),
    path: `src/group-${String(i % 4)}/file-${String(i)}`,
    bytes: 2,
    lines: 1,
  }));
  const offsets: number[] = [];
  const rows = await readRows(
    {
      signal: new AbortController().signal,
      invoke: (_name, raw) => {
        const input = raw as { partOf: string; limit: number; offset: number };
        assert.equal(input.partOf, "milestone");
        offsets.push(input.offset);
        return Promise.resolve({
          items: related.slice(input.offset, input.offset + input.limit),
          total: related.length,
        });
      },
    },
    "example.list",
    relationInput("partOf", "milestone"),
    true,
  );
  const tree = buildTree(rows, "bytes");
  const src = tree.folders.get("src");
  assert.deepEqual(offsets, [0, 500, 1000]);
  assert.equal(tree.count, 1012);
  assert.ok(src);
  assert.equal(src.weight, 2024);
  const group = src.folders.get("group-0");
  assert.ok(group);
  assert.equal(group.rows.length, 253);
  assert.equal(tileSpan(506, tree.weight), "col-span-3");
});

void test("structured participants and steps retain link and panel details", () => {
  const sequence = readSequence({
    participants:
      '[{"id":"client","label":"Client","href":"#collection/demo.list/client"},{"id":"server","label":"Server"}]',
    steps: [
      { id: "reply", order: 2, from: "server", to: "client", label: "Reply", note: "Result" },
      {
        id: "request",
        order: 1,
        from: "client",
        to: "server",
        label: "Request",
        href: "javascript:invalid",
        targetRef: "demo.read",
      },
    ],
  });
  assert.ok(sequence);
  assert.deepEqual(
    sequence.steps.map(({ id }) => id),
    ["request", "reply"],
  );
  assert.equal(sequence.participants[0]?.href, "#collection/demo.list/client");
  assert.equal(sequence.steps[0]?.targetRef, "demo.read");
  assert.equal(sequence.steps[0].href, undefined);
  assert.equal(sequence.steps[1]?.note, "Result");
});
