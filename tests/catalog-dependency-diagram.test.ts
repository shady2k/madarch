import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDependencyPages, parseEndpoints } from "../plugins/page/catalog/src/dependency-diagram.ts";
import type { CatalogEntry } from "../plugins/page/catalog/src/model.ts";

function makeEntry(
  prefix: string,
  label: string,
  areaId: string,
  endpoints: CatalogEntry["endpoints"] = [],
): CatalogEntry {
  return {
    pluginId: prefix,
    enabled: true,
    listOp: `${prefix}.list`,
    prefix,
    label,
    areaId,
    areaLabel: areaId,
    areaOrder: 0,
    openLabel: "Open",
    section: "",
    about: "",
    fields: [],
    relations: [],
    endpoints,
    schemaDiagram: "",
  };
}

void test("parses relation endpoints with localized labels and strips dotted prefixes", () => {
  const parsed = parseEndpoints(
    {
      relations: {
        endpoints: {
          "container.contains-component": [["code.service"], ["code.component"]],
          invalid: "not-an-array",
          empty: [[], ["a"]],
        },
      },
    },
    [{ id: "container.contains-component", label: "Содержит компонент", direction: "forward" }],
  );
  assert.deepEqual(parsed, [
    {
      id: "container.contains-component",
      label: "Содержит компонент",
      from: ["service"],
      to: ["component"],
    },
  ]);
});

void test("includes cross-area prerequisites when filtering by area and skips self-loops", () => {
  const service = makeEntry("service", "Сервисы", "code", [
    { id: "contains", label: "Содержит", from: ["service"], to: ["component"] },
    { id: "self", label: "Сам себе", from: ["service"], to: ["service"] },
  ]);
  const component = makeEntry("component", "Компоненты", "arch");
  const orphan = makeEntry("note", "Заметки", "docs");
  const all = [service, component, orphan];

  const byArea = buildDependencyPages([component], all);
  const first = byArea[0];
  assert.equal(byArea.length, 1);
  assert.ok(first);
  assert.equal(first.nodeCount, 2);
  assert.equal(first.edgeCount, 1);
  assert.equal(first.layers, 2);
  assert.match(first.source, /^flowchart LR\n/);
  assert.match(first.source, /"Сервисы"/);
  assert.match(first.source, /"Компоненты"/);
  assert.match(first.source, /-->\|"Содержит"\|/);

  assert.deepEqual(buildDependencyPages([orphan], all), []);
  assert.deepEqual(buildDependencyPages([], all), []);
});

void test("deduplicates identical edges and escapes Mermaid special characters", () => {
  const a = makeEntry("alpha", 'A "quoted" <tag> #1', "x", [
    { id: "r1", label: "rel & more", from: ["alpha"], to: ["beta"] },
  ]);
  const b = makeEntry("beta", "Beta", "x", [{ id: "r1", label: "rel & more", from: ["alpha"], to: ["beta"] }]);
  const pages = buildDependencyPages([a, b], [a, b]);
  const first = pages[0];
  assert.equal(pages.length, 1);
  assert.ok(first);
  assert.equal(first.edgeCount, 1);
  assert.match(first.source, /A #34;quoted#34; #60;tag#62; #35;1/);
  assert.match(first.source, /rel #38; more/);
});

void test("paginates graphs to at most 16 nodes and 36 edges per page", () => {
  const nodes = Array.from({ length: 24 }, (_, i) =>
    makeEntry(`k${String(i).padStart(2, "0")}`, `Kind ${String(i)}`, "all"),
  );
  const all = nodes.map((node, i) => {
    const next = nodes[i + 1];
    return next
      ? makeEntry(node.prefix, node.label, "all", [
          { id: "next", label: "Next", from: [node.prefix], to: [next.prefix] },
        ])
      : node;
  });
  const pages = buildDependencyPages(all, all);
  assert.ok(pages.length >= 2);
  for (const page of pages) {
    assert.ok(page.nodeCount <= 16);
    assert.ok(page.edgeCount <= 36);
  }
});

void test("terminates cleanly on cyclic relations", () => {
  const a = makeEntry("alpha", "Alpha", "x", [{ id: "c", label: "c", from: ["alpha"], to: ["beta"] }]);
  const b = makeEntry("beta", "Beta", "x", [{ id: "c", label: "c", from: ["beta"], to: ["alpha"] }]);
  const pages = buildDependencyPages([a, b], [a, b]);
  const first = pages[0];
  assert.equal(pages.length, 1);
  assert.ok(first);
  assert.equal(first.edgeCount, 2);
  assert.ok(first.layers <= 3);
});
