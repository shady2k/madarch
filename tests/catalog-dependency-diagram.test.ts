import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { graphValue } from "../packages/contracts/graph/src/index.ts";
import {
  buildCatalogDependenciesHandler,
  buildCatalogDependencyDiagram,
  catalogDependenciesGrants,
  createCatalogDependenciesPlugin,
  decodeCatalogRelations,
  descriptorsToDependencyTypes,
  formatGroupLabel,
  type CatalogDependencyTypeInput,
} from "../apps/madarch/src/catalog-dependencies.ts";
import { catalogDependenciesInput } from "../apps/madarch/src/catalog-dependencies.operation-schemas.ts";
import {
  operationRegistry,
  operations,
  scopedOperations,
  type EntitySchemaMetadata,
  type OperationContext,
  type OperationDescriptor,
  type OperationProvider,
  type RuleAuthority,
} from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { emptySchema } from "../plugins/platform/workspace/src/workspace.operation-schemas.ts";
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

void test("operation handler reads visibleEntitySchemas once per call without invoking schema ops", async () => {
  const descriptors = sampleHandlerDescriptors();
  const invokeCalls: string[] = [];
  let projectionReads = 0;
  const handler = buildCatalogDependenciesHandler(() => undefined);
  const makeCtx = (schemas: ReadonlyMap<string, EntitySchemaMetadata>): OperationContext => ({
    principal: { id: "u1" },
    workspaceId: "ws-1",
    revision: "rev-1",
    opaque: {},
    signal: new AbortController().signal,
    describeWorkspaceReads: () => descriptors,
    visibleEntitySchemas: () => {
      projectionReads += 1;
      return schemas;
    },
    invoke: (name) => {
      invokeCalls.push(name);
      return Promise.reject(new Error(`Unexpected invoke: ${name}`));
    },
  });

  const svcOnly = new Map<string, EntitySchemaMetadata>([["svc", { relations: { endpoints: {} } }]]);
  await assert.rejects(() => handler({ locale: "fr" }, makeCtx(svcOnly)), /Invalid catalog option: locale/);
  await assert.rejects(
    () => handler({ visiblePrefixes: [1] }, makeCtx(svcOnly)),
    /Invalid catalog option: visiblePrefixes/,
  );
  assert.equal(projectionReads, 0);
  assert.deepEqual(invokeCalls, []);

  await handler({ scope: "", expandedGroups: [], locale: "ru" }, makeCtx(svcOnly));
  await handler({ scope: "", expandedGroups: ["space:code"], locale: "ru" }, makeCtx(svcOnly));
  assert.equal(projectionReads, 2);
  assert.deepEqual(invokeCalls, []);
});

void test("catalog schema projection handles legacy entityKind-only collections and role scoping", async () => {
  const fullDescriptors: OperationDescriptor[] = [
    ...sampleHandlerDescriptors(),
    { name: "secret.schema", description: "Secret schema", owner: "secret", mode: "read" },
  ];
  const fullSchemas = new Map<string, EntitySchemaMetadata>([
    ["svc", { relations: { endpoints: { uses: [["code.svc"], ["code.secret"]] } } }],
    ["secret", { relations: { endpoints: { partOf: [["code.secret"], ["code.svc"]] } } }],
  ]);
  const restrictedSchemas = new Map<string, EntitySchemaMetadata>([
    ["svc", { relations: { endpoints: { uses: [["code.svc"], ["code.secret"]] } } }],
  ]);
  const handler = buildCatalogDependenciesHandler(() => undefined);
  const makeCtx = (
    descriptors: readonly OperationDescriptor[],
    schemas: ReadonlyMap<string, EntitySchemaMetadata>,
  ): OperationContext => ({
    principal: { id: "u1" },
    workspaceId: "ws-1",
    revision: "1",
    opaque: {},
    signal: new AbortController().signal,
    describeWorkspaceReads: () => descriptors,
    visibleEntitySchemas: () => schemas,
  });

  const full = await handler({ scope: "space:code", locale: "en" }, makeCtx(fullDescriptors, fullSchemas));
  assert.deepEqual(full.nodes.map((n) => n.id).sort(), ["type:secret", "type:svc"]);
  assert.equal(full.edges.length, 2);

  const restricted = await handler(
    { scope: "space:code", locale: "en" },
    makeCtx(sampleHandlerDescriptors(), restrictedSchemas),
  );
  assert.deepEqual(restricted.nodes.map((n) => n.id).sort(), ["type:secret", "type:svc"]);
  assert.deepEqual(
    restricted.edges.map((e) => e.relationIds),
    [["uses"]],
  );
});

void test("operation handler fails explicitly when visibleEntitySchemas is missing, throws, or omits a readable type", async () => {
  const handler = buildCatalogDependenciesHandler(() => undefined);
  const base: Omit<OperationContext, "visibleEntitySchemas"> = {
    principal: { id: "reader" },
    workspaceId: "ws-1",
    revision: "1",
    opaque: {},
    signal: new AbortController().signal,
    describeWorkspaceReads: sampleHandlerDescriptors,
  };

  await assert.rejects(
    () => handler({ scope: "space:code", locale: "ru" }, base),
    /Visible entity schemas unavailable/,
  );
  await assert.rejects(
    () =>
      handler(
        { scope: "space:code", locale: "ru" },
        {
          ...base,
          visibleEntitySchemas: () => {
            throw new Error("registry boom");
          },
        },
      ),
    /registry boom/,
  );
  await assert.rejects(
    () =>
      handler(
        { scope: "space:code", locale: "ru" },
        { ...base, visibleEntitySchemas: () => new Map<string, EntitySchemaMetadata>() },
      ),
    /Missing visible entity schema for svc\.inventory \(svc\)/,
  );
});

void test("catalog schema reads skip malformed endpoint tuples and retain localized relations", async () => {
  const handler = buildCatalogDependenciesHandler(() => undefined);
  const schema = {
    relations: {
      endpoints: { malformed: [["svc"], ["secret"], ["other"]] },
      exact: [{ relation: "references", to: "secret", labels: { en: ["References"], ru: ["Ссылается"] } }],
    },
  } as unknown as EntitySchemaMetadata;
  const context: OperationContext = {
    principal: { id: "reader" },
    workspaceId: "fixture",
    revision: "1",
    opaque: {},
    signal: new AbortController().signal,
    describeWorkspaceReads: sampleHandlerDescriptors,
    visibleEntitySchemas: () => new Map([["svc", schema]]),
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

function makeScopedListOp(owner: string, withEntityTypeOnList: boolean) {
  return {
    name: `${owner}.list`,
    description: `List ${owner}`,
    locales: { en: { title: `List ${owner}` }, ru: { title: `Список ${owner}` } },
    permission: `${owner}.read`,
    mode: "read" as const,
    inputSchema: emptySchema,
    entityKind: `code.${owner}`,
    ...(withEntityTypeOnList && { entityType: owner }),
    collection: { label: owner, space: "code", columns: [], schemaOperation: `${owner}.schema` },
    handler: () => Promise.resolve({ items: [] }),
  };
}

function makeScopedProvider(
  owner: string,
  target: string,
  relation: string,
  withEntityTypeOnList: boolean,
  schemaCalls: string[],
): OperationProvider {
  const schema = (): EntitySchemaMetadata => ({
    relations: { endpoints: { [relation]: [[`code.${owner}`], [`code.${target}`]] } },
  });
  return {
    owner,
    prefix: owner,
    operations: [
      makeScopedListOp(owner, withEntityTypeOnList),
      {
        name: `${owner}.schema`,
        description: `${owner} schema`,
        locales: { en: { title: `${owner} schema` }, ru: { title: `Схема ${owner}` } },
        permission: `${owner}.read`,
        mode: "read",
        inputSchema: emptySchema,
        entityType: owner,
        entitySchema: schema,
        handler: () => {
          schemaCalls.push(`${owner}.schema`);
          return Promise.resolve(schema());
        },
      },
    ],
  };
}

function makeScopedAuth(allowedOperations: readonly string[]): RuleAuthority {
  return {
    ruleId: "rule-1",
    workspaceId: "ws-1",
    principalId: "u1",
    runId: "run-1",
    runPrincipal: {
      runId: "run-1",
      workspaceId: "ws-1",
      automationId: "rule-1",
      principalId: "u1",
      expiresAt: "2028-01-01T00:00:00.000Z",
      allowedOperations,
      writeOperations: [],
      entityTypes: ["diagram"],
    },
  };
}

function fixturePlugin(id: string, token: ServiceToken<OperationProvider>, provider: OperationProvider): Plugin {
  return {
    manifest: { id, version: "0.1.0", requires: [], provides: [token] },
    setup: (c) => void c.provide(token, provider),
  };
}

const diagramToken: ServiceToken<OperationProvider> = { name: "fixture.diagram", version: "1.0.0" };
const secretToken: ServiceToken<OperationProvider> = { name: "fixture.secret", version: "1.0.0" };

function createScopedCatalogKernel(schemaCalls: string[], perms: readonly string[], sig: AbortSignal) {
  const access = {
    principal: { id: "u1" },
    workspaceId: "ws-1",
    revision: "1",
    permissions: perms,
    opaque: {},
    signal: sig,
  };
  const host = { current: () => access, subscribe: () => () => {} };
  const providers = [
    { token: diagramToken, owner: "diagram", prefix: "diagram" },
    { token: secretToken, owner: "secret", prefix: "secret" },
  ];
  return createKernel({
    plugins: [
      fixturePlugin(
        "diagram-fixture",
        diagramToken,
        makeScopedProvider("diagram", "secret", "describes", false, schemaCalls),
      ),
      fixturePlugin("secret-fixture", secretToken, makeScopedProvider("secret", "diagram", "hides", true, schemaCalls)),
      createOperations({
        host,
        allowRegistration: true,
        validator: createContractValidator(),
        ruleHost: () => host,
        providers,
      }),
      createCatalogDependenciesPlugin(() => undefined),
    ],
    grants: {
      "diagram-fixture": { provide: [diagramToken] },
      "secret-fixture": { provide: [secretToken] },
      operations: { read: [diagramToken, secretToken], provide: [operations, operationRegistry, scopedOperations] },
      ...catalogDependenciesGrants,
    },
  });
}

void test("scoped dispatch reads allowed entity schema without graph.types and skips unauthorized types", async () => {
  const schemaCalls: string[] = [];
  const perms = ["diagram.read", "secret.read"];
  const sig = new AbortController().signal;
  const kernel = createScopedCatalogKernel(schemaCalls, perms, sig);
  await kernel.start();
  try {
    await kernel.use(scopedOperations, async (api) => {
      const invoke = (ops: readonly string[]) =>
        api.invoke(
          makeScopedAuth(ops),
          perms,
          "catalog.dependencies",
          { scope: "space:code", locale: "en" },
          sig,
          () => {},
        );
      const allowed = (await invoke(["catalog.dependencies", "diagram.schema"])) as ReturnType<
        typeof buildCatalogDependencyDiagram
      >;
      assert.deepEqual(
        allowed.edges.map((e) => e.relationIds),
        [["describes"]],
      );
      assert.deepEqual(schemaCalls, []);
      const denied = (await invoke(["catalog.dependencies", "graph.types"])) as ReturnType<
        typeof buildCatalogDependencyDiagram
      >;
      assert.deepEqual(denied.edges, []);
      assert.deepEqual(schemaCalls, []);
    });
  } finally {
    await kernel.stop();
  }
});
