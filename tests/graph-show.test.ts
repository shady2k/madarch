import assert from "node:assert/strict";
import { test } from "node:test";
import { readText, showNode } from "../packages/graph-query/src/inspect.ts";
import { neighborEdges } from "../packages/graph-query/src/navigation.ts";
import { snapshotOf } from "../packages/graph-query/src/snapshot.ts";

const text = "export const handler = () => true;\n".repeat(1800);
const citation = {
  source: "git",
  path: "src/pairing.ts",
  lineStart: 10,
  commitSha: "revision",
  verifiedAt: "2026-12-27T00:00:00Z",
};
const root = { kind: "node", value: { id: "file", kind: "file", fields: { text, language: "typescript" } } };

function references(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const id = `symbol-${String(index)}`;
    return [
      { kind: "node", value: { id, kind: "symbol", title: id } },
      {
        id: `support-${id}`,
        validFrom: citation.verifiedAt,
        fact: {
          kind: "edge",
          value: {
            id: `ref-${id}`,
            fromId: "file",
            toId: id,
            relationType: "contains",
            note: "Declaration",
            evidence: citation,
            version: 1,
            producerId: "repo",
            active: true,
          },
        },
      },
    ];
  }).flat();
}

void test("graph.show caps edge results and previews nested text while graph.text returns it in full", () => {
  const snapshot = snapshotOf([root, ...references(70)]);
  const result = showNode(snapshot, {
    id: "file",
    direction: "out",
    include: ["fields", "edges", "backlinks", "evidence"],
  });
  assert.equal(result.status, "found");
  const raw = JSON.stringify(result);
  assert.ok(Buffer.byteLength(raw) < 9000, `graph.show returned ${String(Buffer.byteLength(raw))} bytes`);
  assert.ok("fieldsTruncated" in result);
  assert.equal(result.fieldsTruncated, true);
  assert.ok("fields" in result);
  assert.deepEqual(result.fields.fields, { text: text.slice(0, 255) + "…", language: "typescript" });
  const page = readText(snapshot, { id: "file", field: "text", lineStart: 1 });
  assert.equal(page.status, "found");
  assert.ok("text" in page);
  assert.equal(page.text, text.split("\n").slice(0, 100).join("\n"));
  const { edges, edgesTotal, edgesHasMore, backlinks, backlinksTotal, backlinksHasMore } = result as Record<
    string,
    unknown
  >;
  assert.equal(edgesTotal, 70);
  assert.equal(edgesHasMore, true);
  assert.deepEqual(backlinks, []);
  assert.equal(backlinksTotal, 0);
  assert.equal(backlinksHasMore, false);
  assert.ok(Array.isArray(edges));
  assert.equal(edges.length, 25);
  assert.deepEqual(edges[0], {
    id: "ref-symbol-0",
    fromId: "file",
    toId: "symbol-0",
    relationType: "contains",
    neighbor: { type: "symbol", title: "symbol-0" },
    note: "Declaration",
    evidence: citation,
  });
});

void test("an inbound traversal retains the root and endpoints of the returned edges", () => {
  const snapshot = snapshotOf([root, ...references(3)]);
  const result = showNode(snapshot, {
    id: "symbol-0",
    direction: "in",
    depth: 2,
    limit: 1,
    include: ["backlinks"],
  });
  assert.equal(result.status, "found");
  assert.deepEqual(result.traversal, {
    total: 1,
    hasMore: false,
    nodes: [
      { id: "file", type: "file", key: null, title: "file" },
      { id: "symbol-0", type: "symbol", key: null, title: "symbol-0" },
    ],
    edges: [
      {
        id: "ref-symbol-0",
        fromId: "file",
        toId: "symbol-0",
        relationType: "contains",
        neighbor: { type: "file", title: "file" },
        note: "Declaration",
      },
    ],
  });
});

void test("graph.neighbors combines node and relation filters; empty filters match all", () => {
  const snapshot = snapshotOf([root, ...references(3)]);
  const selected = (relationTypes: string[], nodeTypes: string[]) =>
    neighborEdges(snapshot, { id: "file", direction: "out", relationTypes, nodeTypes });
  assert.deepEqual(
    selected([], [])?.map(({ id }) => id),
    ["ref-symbol-0", "ref-symbol-1", "ref-symbol-2"],
  );
  assert.deepEqual(
    selected(["contains"], ["symbol"])?.map(({ id }) => id),
    ["ref-symbol-0", "ref-symbol-1", "ref-symbol-2"],
  );
  assert.deepEqual(selected(["other"], ["symbol"]), []);
  assert.deepEqual(selected(["contains"], ["file"]), []);
});

void test("graph snapshots accept wrapped and bare rows and skip non-JSON fields", () => {
  const snapshot = snapshotOf([
    { kind: "node", value: { id: "bare", fields: { count: 2 } } },
    { id: "support-wrapped", validFrom: citation.verifiedAt, fact: { kind: "node", value: { id: "wrapped" } } },
    { kind: "node", value: { id: "invalid", fields: { callback: () => null } } },
  ]);
  assert.deepEqual([...snapshot.nodes.keys()], ["bare", "wrapped"]);
  assert.deepEqual(snapshot.nodes.get("bare")?.fields.fields, { count: 2 });
  assert.equal(snapshot.nodes.get("wrapped")?.evidence.supportId, "support-wrapped");
});
