import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { graphValue } from "../packages/contracts/graph/src/index.ts";
import {
  buildCatalogDependenciesHandler,
  buildCatalogDependencyDiagram,
  decodeCatalogRelations,
  descriptorsToDependencyTypes,
  formatGroupLabel,
  type CatalogDependencyTypeInput,
} from "../apps/madarch/src/catalog-dependencies.ts";
import { catalogDependenciesInput } from "../apps/madarch/src/catalog-dependencies.operation-schemas.ts";
import type { OperationContext, OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { parseEndpoints } from "../plugins/page/catalog/src/dependency-diagram.ts";

function makeType(
  prefix: string,
  label: string,
  areaId: string,
  areaLabel: string,
  areaOrder: number,
  endpoints: CatalogDependencyTypeInput["endpoints"] = [],
): CatalogDependencyTypeInput {
  return { prefix, listOp: `${prefix}.list`, label, areaId, areaLabel, areaOrder, endpoints };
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

void test("formats localized group labels with proper Russian and English pluralization", () => {
  assert.equal(formatGroupLabel("Требования", 1, "ru"), "Требования · 1 тип");
  assert.equal(formatGroupLabel("Требования", 2, "ru"), "Требования · 2 типа");
  assert.equal(formatGroupLabel("Инфраструктура", 5, "ru"), "Инфраструктура · 5 типов");
  assert.equal(formatGroupLabel("Requirements", 1, "en"), "Requirements · 1 type");
  assert.equal(formatGroupLabel("Requirements", 3, "en"), "Requirements · 3 types");
});

function sampleCodeTypes(): CatalogDependencyTypeInput[] {
  return [
    makeType("service", "Сервис", "code", "Код", 0, [
      { id: "contains", label: "содержит", from: ["service"], to: ["component"] },
      { id: "impl-1", label: "реализует", from: ["service"], to: ["req"] },
      { id: "impl-2", label: "уточняет", from: ["service"], to: ["story"] },
      { id: "deployed", label: "развёрнут на", from: ["service"], to: ["cluster"] },
    ]),
    makeType("component", "Компонент", "code", "Код", 0),
    makeType("req", "Требование", "requirements", "Требования", 1),
    makeType("story", "Пользовательская история", "requirements", "Требования", 1),
    makeType("cluster", "Кластер", "infra", "Инфраструктура", 2),
    makeType("unused", "Изолированный", "misc", "Разное", 3),
  ];
}

void test("specific area keeps focus types individual, clusters external areas with >1 type, leaves single external type ungrouped", () => {
  const result = buildCatalogDependencyDiagram(sampleCodeTypes(), { scope: "code", locale: "ru" });
  assert.equal(result.nodes.find((n) => n.prefix === "service")?.kind, "type");
  assert.equal(result.nodes.find((n) => n.prefix === "component")?.kind, "type");
  const reqGroup = result.nodes.find((n) => n.id === "group:requirements");
  assert.ok(reqGroup);
  assert.equal(reqGroup.kind, "group");
  assert.equal(reqGroup.label, "Требования · 2 типа");
  assert.equal(reqGroup.expanded, false);
  assert.equal(
    result.nodes.some((n) => n.prefix === "req" || n.prefix === "story"),
    false,
  );
  assert.equal(result.nodes.find((n) => n.prefix === "cluster")?.kind, "type");
  assert.equal(
    result.nodes.some((n) => n.areaId === "misc"),
    false,
  );
  assert.equal(result.edges.find((e) => e.from === "type:service" && e.to === "group:requirements")?.count, 2);
});

void test("generates likec4, mermaid, and valid archify sources for clustered graphs", () => {
  const result = buildCatalogDependencyDiagram(sampleCodeTypes(), { scope: "code", locale: "ru" });
  assert.deepEqual(
    result.engines.map((e) => e.id),
    ["likec4", "mermaid", "archify"],
  );
  const archifyJson = z
    .object({ diagram_type: z.string(), components: graphValue.array() })
    .parse(JSON.parse(result.engines.find((e) => e.id === "archify")?.source ?? "{}"));
  assert.equal(archifyJson.diagram_type, "architecture");
  assert.equal(archifyJson.components.length, result.nodes.length);
});

function findArchifyComponent(result: ReturnType<typeof buildCatalogDependencyDiagram>, id: string) {
  const source = result.engines.find((e) => e.id === "archify")?.source ?? "{}";
  const parsed = JSON.parse(source) as { components?: readonly { id?: string; sublabel?: string }[] };
  return parsed.components?.find((c) => c.id === id);
}

void test("expanding a collapsed external group in specific area reveals its individual types", () => {
  const types: CatalogDependencyTypeInput[] = [
    makeType("service", "Сервис", "code", "Код", 0, [
      { id: "impl-1", label: "реализует", from: ["service"], to: ["req"] },
      { id: "impl-2", label: "уточняет", from: ["service"], to: ["story"] },
    ]),
    makeType("req", "Требование", "requirements", "Требования", 1),
    makeType("story", "История", "requirements", "Требования", 1),
  ];

  const expanded = buildCatalogDependencyDiagram(types, {
    scope: "code",
    expandedGroups: ["requirements"],
    locale: "ru",
  });
  assert.equal(
    expanded.nodes.some((n) => n.id === "group:requirements"),
    false,
  );
  assert.equal(
    expanded.nodes.some((n) => n.prefix === "req"),
    true,
  );
  assert.equal(
    expanded.nodes.some((n) => n.prefix === "story"),
    true,
  );
  const groupMeta = expanded.groups.find((g) => g.areaId === "requirements");
  assert.equal(groupMeta?.expanded, true);
  const mermaid = expanded.engines.find((e) => e.id === "mermaid")?.source ?? "";
  assert.match(mermaid, /subgraph\s+g_requirements\[/);
  const likec4 = expanded.engines.find((e) => e.id === "likec4")?.source ?? "";
  assert.match(likec4, /g_requirements\s*=\s*area\s+'[^']+'\s*\{/);
  const archifyGroup = findArchifyComponent(expanded, "g_requirements");
  assert.ok(archifyGroup, "Archify must emit a clickable group node for expanded external group");
  assert.equal(archifyGroup.sublabel, "Свернуть группу");
});

void test("empty visiblePrefixes returns empty diagram instead of full catalog", () => {
  const result = buildCatalogDependencyDiagram(sampleCodeTypes(), {
    scope: "",
    locale: "ru",
    visiblePrefixes: [],
  });
  assert.equal(result.nodes.length, 0);
  assert.equal(result.edges.length, 0);
  assert.equal(result.summary.nodeCount, 0);
  assert.equal("maxItems" in catalogDependenciesInput.properties.visiblePrefixes, false);
  assert.equal("maxItems" in catalogDependenciesInput.properties.expandedGroups, false);
});

function sampleHandlerDescriptors(): OperationDescriptor[] {
  return [
    {
      name: "svc.inventory",
      description: "List services",
      entityType: "svc",
      owner: "svc",
      mode: "read",
      collection: { label: "Services", space: "code", columns: [], schemaOperation: "svc.schema" },
    },
    { name: "svc.schema", description: "Service schema", owner: "svc", mode: "read" },
    {
      name: "secret.list",
      description: "List secret",
      entityKind: "code.secret",
      owner: "secret",
      mode: "read",
      collection: { label: "Secret", space: "code", columns: [], schemaOperation: "secret.schema" },
    },
  ];
}

void test("catalog schema resolves canonical relation labels for every diagram engine", () => {
  const descriptors = sampleHandlerDescriptors().map((op) => {
    if (op.entityType !== "svc" || !op.collection) return op;
    return {
      ...op,
      collection: {
        ...op.collection,
        locales: {
          en: { "rel-partOf:forward": "Part of" },
          ru: { "rel-partOf:forward": "Является частью" },
        },
      },
    };
  });
  const schemas = new Map([
    [
      "svc.inventory",
      decodeCatalogRelations({ relations: { endpoints: { partOf: [["code.svc"], ["code.secret"]] } } }),
    ],
  ]);
  const types = descriptorsToDependencyTypes(descriptors, {}, "ru", schemas);
  assert.deepEqual(
    types.map(({ prefix, listOp }) => [prefix, listOp]),
    [
      ["svc", "svc.inventory"],
      ["secret", "secret.list"],
    ],
  );
  const diagram = buildCatalogDependencyDiagram(types, { expandedGroups: ["space:code"], locale: "ru" });
  assert.equal(diagram.summary.areaCount, 1);
  assert.equal(diagram.edges[0]?.label, "Является частью");
  for (const engine of diagram.engines) {
    assert.ok(engine.source.includes("Является частью"), engine.id);
    assert.ok(!engine.source.includes("partOf"), engine.id);
  }
});

void test("operation handler uses caller context and caches schemas per workspace revision", async () => {
  const descriptors = sampleHandlerDescriptors();
  const calls: string[] = [];
  const handler = buildCatalogDependenciesHandler(() => undefined);
  const makeCtx = (revision: string): OperationContext => ({
    principal: { id: "u1" },
    workspaceId: "ws-1",
    revision,
    opaque: {},
    signal: new AbortController().signal,
    describeWorkspaceReads: () => descriptors,
    invoke: (name) => {
      calls.push(name);
      return Promise.resolve({ relations: { endpoints: {} } });
    },
  });

  await assert.rejects(() => handler({ locale: "fr" }, makeCtx("rev-1")), /Invalid catalog option: locale/);
  await assert.rejects(
    () => handler({ visiblePrefixes: [1] }, makeCtx("rev-1")),
    /Invalid catalog option: visiblePrefixes/,
  );
  assert.deepEqual(calls, []);

  await handler({ scope: "", expandedGroups: [], locale: "ru" }, makeCtx("rev-1"));
  await handler({ scope: "", expandedGroups: ["space:code"], locale: "ru" }, makeCtx("rev-1"));
  assert.deepEqual(calls, ["svc.schema"]);

  await handler({ scope: "", expandedGroups: [], locale: "ru" }, makeCtx("rev-2"));
  assert.deepEqual(calls, ["svc.schema", "svc.schema"]);
});

void test("catalog schema reads skip malformed endpoint tuples and retain localized relations", async () => {
  const handler = buildCatalogDependenciesHandler(() => undefined);
  const context: OperationContext = {
    principal: { id: "reader" },
    workspaceId: "fixture",
    revision: "1",
    opaque: {},
    signal: new AbortController().signal,
    describeWorkspaceReads: sampleHandlerDescriptors,
    invoke: () =>
      Promise.resolve({
        relations: {
          endpoints: { malformed: [["svc"], ["secret"], ["other"]] },
          exact: [{ relation: "references", to: "secret", labels: { en: ["References"], ru: ["Ссылается"] } }],
        },
      }),
  };
  for (const [locale, label] of [
    ["en", "References"],
    ["ru", "Ссылается"],
  ] as const) {
    const result = await handler({ locale, scope: "space:code" }, context);
    assert.deepEqual(
      result.edges.map(({ label, relationIds }) => ({ label, relationIds })),
      [{ label, relationIds: ["references"] }],
    );
  }
});

void test("all-areas mode renders area groups with aggregated edges and expands requested groups on server", () => {
  const types: CatalogDependencyTypeInput[] = [
    makeType("service", "Сервис", "code", "Код", 0, [
      { id: "uses", label: "использует", from: ["service"], to: ["db"] },
      { id: "hosts", label: "хранит", from: ["component"], to: ["db"] },
    ]),
    makeType("component", "Компонент", "code", "Код", 0),
    makeType("db", "База данных", "data", "Данные", 1),
  ];

  const collapsed = buildCatalogDependencyDiagram(types, { scope: "", locale: "ru" });
  assert.equal(collapsed.nodes.length, 2);
  assert.ok(collapsed.nodes.every((n) => n.kind === "group"));
  assert.equal(collapsed.edges.length, 1);
  assert.equal(collapsed.edges[0]?.count, 2);

  const expanded = buildCatalogDependencyDiagram(types, {
    scope: "all",
    expandedGroups: ["code"],
    locale: "ru",
  });
  assert.equal(
    expanded.nodes.some((n) => n.prefix === "service"),
    true,
  );
  assert.equal(
    expanded.nodes.some((n) => n.prefix === "component"),
    true,
  );
  assert.equal(
    expanded.nodes.some((n) => n.id === "group:data"),
    true,
  );
  const mermaid = expanded.engines.find((e) => e.id === "mermaid")?.source ?? "";
  assert.match(mermaid, /subgraph\s+g_code\[/);
  const likec4 = expanded.engines.find((e) => e.id === "likec4")?.source ?? "";
  assert.match(likec4, /g_code\s*=\s*area/);
  assert.ok(findArchifyComponent(expanded, "g_code"));
});

void test("no client or server pagination: large graph is returned completely in one diagram", () => {
  const types: CatalogDependencyTypeInput[] = [];
  for (let i = 0; i < 24; i += 1) {
    const next = (i + 1) % 24;
    types.push(
      makeType(`t${String(i)}`, `Тип ${String(i)}`, "code", "Код", 0, [
        { id: `rel-${String(i)}`, label: "связан", from: [`t${String(i)}`], to: [`t${String(next)}`] },
      ]),
    );
  }
  const result = buildCatalogDependencyDiagram(types, { scope: "code", locale: "ru" });
  assert.equal(result.nodes.length, 24);
  assert.equal(result.edges.length, 24);
  const mermaid = result.engines.find((e) => e.id === "mermaid")?.source ?? "";
  assert.equal((mermaid.match(/-->/g) ?? []).length, 24);
});
