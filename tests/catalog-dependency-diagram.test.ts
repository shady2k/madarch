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

void test("operation handler reads describeWorkspaceReads once with includeEntitySchemas and never invokes schema ops", async () => {
  const invokeCalls: string[] = [];
  const describeCalls: unknown[] = [];
  const descriptors = sampleHandlerDescriptors().map((op) =>
    op.name === "svc.inventory" ? { ...op, entitySchema: { relations: { endpoints: {} } } } : op,
  );
  const handler = buildCatalogDependenciesHandler(() => undefined);
  const context: OperationContext = {
    principal: { id: "u1" },
    workspaceId: "ws-1",
    revision: "rev-1",
    opaque: {},
    signal: new AbortController().signal,
    describeWorkspaceReads: (names, kind, options) => {
      describeCalls.push([names, kind, options]);
      return descriptors;
    },
    invoke: (name) => {
      invokeCalls.push(name);
      return Promise.reject(new Error(`Unexpected invoke: ${name}`));
    },
  };

  await assert.rejects(() => handler({ locale: "fr" }, context), /Invalid catalog option: locale/);
  await assert.rejects(() => handler({ visiblePrefixes: [1] }, context), /Invalid catalog option: visiblePrefixes/);
  assert.equal(describeCalls.length, 0);
  assert.deepEqual(invokeCalls, []);

  await handler({ scope: "", expandedGroups: [], locale: "ru" }, context);
  await handler({ scope: "", expandedGroups: ["space:code"], locale: "ru" }, context);
  assert.deepEqual(describeCalls, [
    [undefined, undefined, { includeEntitySchemas: true }],
    [undefined, undefined, { includeEntitySchemas: true }],
  ]);
  assert.deepEqual(invokeCalls, []);
});

void test("catalog schema projection keeps visible nodes for denied schemas and surfaces projection errors", async () => {
  const handler = buildCatalogDependenciesHandler(() => undefined);
  const descriptors = sampleHandlerDescriptors().map((op) =>
    op.name === "svc.inventory"
      ? { ...op, entitySchema: { relations: { endpoints: { uses: [["code.svc"], ["code.secret"]] } } } }
      : op,
  );
  const base = {
    principal: { id: "u1" },
    workspaceId: "ws-1",
    revision: "1",
    opaque: {},
    signal: new AbortController().signal,
  };
  const ok = await handler(
    { scope: "space:code", locale: "en" },
    { ...base, describeWorkspaceReads: () => descriptors },
  );
  assert.deepEqual(ok.nodes.map((n) => n.id).sort(), ["type:secret", "type:svc"]);
  assert.deepEqual(
    ok.edges.map((e) => e.relationIds),
    [["uses"]],
  );
  const broken = () => {
    throw new Error("Missing entity schema metadata for svc.schema");
  };
  await assert.rejects(
    () => handler({ scope: "space:code", locale: "ru" }, { ...base, describeWorkspaceReads: broken }),
    /Missing entity schema metadata for svc\.schema/,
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
  const descriptors = sampleHandlerDescriptors().map((op) =>
    op.name === "svc.inventory" ? { ...op, entitySchema: schema } : op,
  );
  const context: OperationContext = {
    principal: { id: "reader" },
    workspaceId: "fixture",
    revision: "1",
    opaque: {},
    signal: new AbortController().signal,
    describeWorkspaceReads: () => descriptors,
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
  schemaPermission = `${owner}.read`,
  entitySchema?: () => EntitySchemaMetadata,
): OperationProvider {
  const defaultSchema = (): EntitySchemaMetadata => ({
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
        permission: schemaPermission,
        mode: "read",
        inputSchema: emptySchema,
        entityType: owner,
        entitySchema: entitySchema ?? defaultSchema,
        handler: () => {
          schemaCalls.push(`${owner}.schema`);
          return Promise.resolve((entitySchema ?? defaultSchema)());
        },
      },
    ],
  };
}

function makeScopedAuth(
  allowedOperations: readonly string[],
  entityTypes: readonly string[] = ["diagram"],
): RuleAuthority {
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
      entityTypes,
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

type ScopedKernelOpts = {
  schemaCalls: string[];
  perms: readonly string[];
  sig: AbortSignal;
  diagramSchemaPerm?: string;
  diagramEntitySchema?: () => EntitySchemaMetadata;
};

const scopedGrants = {
  "diagram-fixture": { provide: [diagramToken] },
  "secret-fixture": { provide: [secretToken] },
  operations: { read: [diagramToken, secretToken], provide: [operations, operationRegistry, scopedOperations] },
  ...catalogDependenciesGrants,
};

function createScopedCatalogKernel(o: ScopedKernelOpts) {
  const access = {
    principal: { id: "u1" },
    workspaceId: "ws-1",
    revision: "1",
    permissions: o.perms,
    opaque: {},
    signal: o.sig,
  };
  const host = { current: () => access, subscribe: () => () => {} };
  const diagram = makeScopedProvider(
    "diagram",
    "secret",
    "describes",
    false,
    o.schemaCalls,
    o.diagramSchemaPerm,
    o.diagramEntitySchema,
  );
  const secret = makeScopedProvider("secret", "diagram", "hides", true, o.schemaCalls);
  const opsOpts = {
    host,
    allowRegistration: true,
    validator: createContractValidator(),
    ruleHost: () => host,
    providers: [
      { token: diagramToken, owner: "diagram", prefix: "diagram" },
      { token: secretToken, owner: "secret", prefix: "secret" },
    ],
  };
  return createKernel({
    plugins: [
      fixturePlugin("diagram-fixture", diagramToken, diagram),
      fixturePlugin("secret-fixture", secretToken, secret),
      createOperations(opsOpts),
      createCatalogDependenciesPlugin(() => undefined),
    ],
    grants: scopedGrants,
  });
}

type ScopedInvoker = (
  ops: readonly string[],
  types?: readonly string[],
) => Promise<ReturnType<typeof buildCatalogDependencyDiagram>>;

async function assertScopedMatrix(invoke: ScopedInvoker, schemaCalls: string[]) {
  const allowed = await invoke(["catalog.dependencies", "diagram.schema"]);
  assert.deepEqual(allowed.nodes.map((n) => n.id).sort(), ["type:diagram", "type:secret"]);
  assert.deepEqual(
    allowed.edges.map((e) => e.relationIds),
    [["describes"]],
  );
  const graphTypesOnly = await invoke(["catalog.dependencies", "graph.types"]);
  assert.deepEqual(graphTypesOnly.nodes.map((n) => n.id).sort(), ["type:diagram", "type:secret"]);
  assert.deepEqual(graphTypesOnly.edges, []);
  const mismatched = await invoke(["catalog.dependencies", "diagram.schema"], ["other"]);
  assert.deepEqual(
    mismatched.edges.map((e) => e.relationIds),
    [["describes"]],
  );
  const full = await invoke(["catalog.dependencies", "diagram.schema", "secret.schema"], ["diagram", "secret"]);
  assert.deepEqual(full.edges.map((e) => e.relationIds).sort(), [["describes"], ["hides"]]);
  assert.deepEqual(schemaCalls, []);
}

async function withScopedKernel(o: ScopedKernelOpts, fn: (invoke: ScopedInvoker) => Promise<void>) {
  const kernel = createScopedCatalogKernel(o);
  await kernel.start();
  try {
    await kernel.use(scopedOperations, (api) =>
      fn(
        (ops, types = ["diagram"]) =>
          api.invoke(
            makeScopedAuth(ops, types),
            o.perms,
            "catalog.dependencies",
            { scope: "space:code", locale: "en" },
            o.sig,
            () => {},
          ) as Promise<ReturnType<typeof buildCatalogDependencyDiagram>>,
      ),
    );
  } finally {
    await kernel.stop();
  }
}

void test("scoped dispatch matches nested .schema admission without invoking schema handlers", async () => {
  const schemaCalls: string[] = [];
  const o = { schemaCalls, perms: ["diagram.read", "secret.read", "graph.read"], sig: new AbortController().signal };
  await withScopedKernel(o, (invoke) => assertScopedMatrix(invoke, schemaCalls));
});

void test("scoped dispatch omits edges when host lacks schema permission and surfaces metadata errors", async () => {
  const schemaCalls: string[] = [];
  const base = { schemaCalls, perms: ["diagram.read", "secret.read"], sig: new AbortController().signal };
  await withScopedKernel({ ...base, diagramSchemaPerm: "diagram.schema.read" }, async (invoke) => {
    const res = await invoke(["catalog.dependencies", "diagram.schema"]);
    assert.deepEqual(res.nodes.map((n) => n.id).sort(), ["type:diagram", "type:secret"]);
    assert.deepEqual(res.edges, []);
    assert.deepEqual(schemaCalls, []);
  });
  const broken = () => {
    throw new Error("schema metadata boom");
  };
  await withScopedKernel({ ...base, diagramEntitySchema: broken }, (invoke) =>
    assert.rejects(() => invoke(["catalog.dependencies", "diagram.schema"]), /Operation failed|schema metadata boom/),
  );
});

const untypedToken: ServiceToken<OperationProvider> = { name: "fixture.untyped", version: "1.0.0" };
const legacyToken: ServiceToken<OperationProvider> = { name: "fixture.legacy", version: "1.0.0" };
const appSchemaToken: ServiceToken<OperationProvider> = { name: "fixture.appschema", version: "1.0.0" };

function makeMatrixProvider(
  owner: string,
  scope: "app" | "workspace",
  entityKind: string | undefined,
  calls: string[],
  meta?: () => EntitySchemaMetadata,
): OperationProvider {
  return {
    owner,
    prefix: owner,
    operations: [
      {
        name: `${owner}.list`,
        description: `List ${owner}`,
        locales: { en: { title: `List ${owner}` }, ru: { title: `Список ${owner}` } },
        permission: `${owner}.read`,
        mode: "read",
        inputSchema: emptySchema,
        ...(entityKind !== undefined && { entityKind }),
        collection: { label: owner, space: "code", columns: [], schemaOperation: `${owner}.schema` },
        handler: () => Promise.resolve({ items: [] }),
      },
      {
        name: `${owner}.schema`,
        description: `${owner} schema`,
        locales: { en: { title: `${owner} schema` }, ru: { title: `Схема ${owner}` } },
        permission: `${owner}.read`,
        scope,
        mode: "read",
        inputSchema: emptySchema,
        ...(meta !== undefined && { entityType: owner, entitySchema: meta }),
        handler: () => {
          calls.push(`${owner}.schema`);
          return Promise.resolve(meta ? meta() : {});
        },
      },
    ],
  };
}

const matrixGrants = {
  "untyped-fixture": { provide: [untypedToken] },
  "legacy-fixture": { provide: [legacyToken] },
  "appschema-fixture": { provide: [appSchemaToken] },
  operations: {
    read: [untypedToken, legacyToken, appSchemaToken],
    provide: [operations, operationRegistry, scopedOperations],
  },
  ...catalogDependenciesGrants,
};

const matrixProviders = [
  { token: untypedToken, owner: "untyped", prefix: "untyped" },
  { token: legacyToken, owner: "legacy", prefix: "legacy" },
  { token: appSchemaToken, owner: "appschema", prefix: "appschema" },
];

const legacyMatrixMeta = () => ({ relations: { endpoints: { links: [["code.legacy"], ["code.appschema"]] } } });

function matrixFixturePlugins(calls: string[], withLegacyMeta: boolean): Plugin[] {
  const legacyMeta = withLegacyMeta ? legacyMatrixMeta : undefined;
  return [
    fixturePlugin("untyped-fixture", untypedToken, makeMatrixProvider("untyped", "workspace", undefined, calls)),
    fixturePlugin(
      "legacy-fixture",
      legacyToken,
      makeMatrixProvider("legacy", "workspace", "code.legacy", calls, legacyMeta),
    ),
    fixturePlugin("appschema-fixture", appSchemaToken, makeMatrixProvider("appschema", "app", "code.appschema", calls)),
  ];
}

function makeProjectionMatrixKernel(
  calls: string[],
  perms: readonly string[],
  sig: AbortSignal,
  withLegacyMeta: boolean,
) {
  const access = {
    principal: { id: "u1" },
    workspaceId: "ws-1",
    revision: "1",
    permissions: perms,
    opaque: {},
    signal: sig,
  };
  const host = { current: () => access, subscribe: () => () => {} };
  const ops = createOperations({
    host,
    allowRegistration: true,
    validator: createContractValidator(),
    ruleHost: () => host,
    providers: matrixProviders,
  });
  return createKernel({
    plugins: [...matrixFixturePlugins(calls, withLegacyMeta), ops, createCatalogDependenciesPlugin(() => undefined)],
    grants: matrixGrants,
  });
}

void test("projection matrix: untyped ignored, legacy entityKind keeps node+edge, app schema keeps node without edge, missing metadata throws", async () => {
  const calls: string[] = [];
  const perms = ["diagram.read", "untyped.read", "legacy.read", "appschema.read"];
  const sig = new AbortController().signal;
  const okKernel = makeProjectionMatrixKernel(calls, perms, sig, true);
  await okKernel.start();
  try {
    await okKernel.use(operations, async (api) => {
      const res = (await api.invoke("catalog.dependencies", { scope: "space:code", locale: "en" }, sig)) as ReturnType<
        typeof buildCatalogDependencyDiagram
      >;
      assert.deepEqual(res.nodes.map((n) => n.id).sort(), ["type:appschema", "type:legacy"]);
      assert.deepEqual(
        res.edges.map((e) => e.relationIds),
        [["links"]],
      );
      assert.deepEqual(calls, []);
    });
  } finally {
    await okKernel.stop();
  }
  const missingKernel = makeProjectionMatrixKernel(calls, perms, sig, false);
  await missingKernel.start();
  try {
    await missingKernel.use(operations, (api) =>
      assert.rejects(
        () => api.invoke("catalog.dependencies", { scope: "space:code", locale: "en" }, sig),
        /Operation failed|Missing entity schema metadata/,
      ),
    );
  } finally {
    await missingKernel.stop();
  }
});
