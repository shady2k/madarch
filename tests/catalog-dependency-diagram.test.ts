import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { readBuiltinCatalog } from "../plugins/platform/marketplace/src/catalog.ts";
import { createMarketplaceStorage } from "../plugins/storage/marketplace/src/index.ts";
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
      direction: "forward",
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

void test("deduplicates inverse and forward declarations of the same relation id and keeps distinct relations", () => {
  const component = makeEntry("component", "Компоненты", "arch", [
    {
      id: "container.contains-component",
      label: "Входящая: Содержит компонент",
      direction: "inverse",
      from: ["service"],
      to: ["component"],
    },
    {
      id: "service.deploys-component",
      label: "Разворачивает компонент",
      direction: "forward",
      from: ["service"],
      to: ["component"],
    },
  ]);
  const service = makeEntry("service", "Сервисы", "code", [
    {
      id: "container.contains-component",
      label: "Содержит компонент",
      direction: "forward",
      from: ["service"],
      to: ["component"],
    },
  ]);

  const pages = buildDependencyPages([component, service], [component, service]);
  const first = pages[0];
  assert.equal(pages.length, 1);
  assert.ok(first);
  assert.equal(first.edgeCount, 2);
  assert.match(first.source, /-->\|"Содержит компонент"\|/);
  assert.match(first.source, /-->\|"Разворачивает компонент"\|/);
  assert.doesNotMatch(first.source, /Входящая: Содержит компонент/);
});

void test("resolves localized labels for builtin entity plugins from their existing locales metadata", () => {
  const pluginsRoot = path.resolve(import.meta.dirname, "../plugins");
  const snapshot = readBuiltinCatalog(pluginsRoot, createMarketplaceStorage().storage);
  const byId = new Map(snapshot.plugins.map((item) => [item.id, item]));
  assert.equal(byId.get("milestone")?.locales?.ru?.title, "Вехи");
  assert.equal(byId.get("module")?.locales?.ru?.title, "Модули");
});

void test("prefers manifest madarch.locales over plugin locales fallback", () => {
  const override = readBuiltinCatalog("/unused", {
    readSources: () => [],
    writeSources: () => undefined,
    readLocalIndex: () => ({}),
    readPackages: () => [
      {
        category: "entity",
        dirName: "sample",
        manifest: {
          name: "@madarch/plugin-sample",
          madarch: { id: "sample", locales: { ru: { title: "Из манифеста" } } },
        },
        locales: { ru: { menu: "Из файла локали", description: "Описание из файла" } },
      },
    ],
  });
  const ru = override.plugins[0]?.locales?.ru;
  assert.ok(ru);
  assert.equal(ru.title, "Из манифеста");
  assert.equal(ru.description, "Описание из файла");
});

void test("emits click links only for safe relative/hash hrefs on dependency diagram nodes", () => {
  const req = makeEntry("requirement", "Требования", "product", [
    { id: "r", label: "Реализуется", from: ["requirement"], to: ["task"] },
  ]);
  const task = makeEntry("task", "Задачи", "work");
  const bad = makeEntry("bad", "Bad", "work", [{ id: "x", label: "x", from: ["bad"], to: ["task"] }]);
  const hrefs = new Map([
    ["requirement", "#catalog?area=product&type=requirement.list"],
    ["task", "#catalog?area=work&type=task.list"],
    ["bad", 'javascript:alert("1")'],
  ]);
  const pages = buildDependencyPages([req, task, bad], [req, task, bad], (prefix) => hrefs.get(prefix));
  const first = pages[0];
  assert.ok(first);
  assert.match(first.source, /click n\d+ href "#catalog\?area=product&type=requirement\.list" "Требования" _self/);
  assert.match(first.source, /click n\d+ href "#catalog\?area=work&type=task\.list" "Задачи" _self/);
  assert.doesNotMatch(first.source, /javascript:/);
});
