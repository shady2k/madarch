import { entityReferencePolicy } from "../apps/madarch/src/entities.ts";
import { resolveScope as resolveGraphScope, runDeterministic } from "../apps/madarch/src/graph-wiring.ts";
import {
  aiFor,
  aiProvider,
  aiStore,
  type AiPolicy,
  type AiProvider,
  type AiProviderOpenInput,
  type AiRunObserver,
  type AiRunResult,
} from "../packages/contracts/ai/src/index.ts";
import { makeMdFixture } from "./fill-md-fixture.ts";
import { resolveFixtureSource } from "./fill-source-fixture.ts";
export { makeMdFixture };
import { graph, graphStorage, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import {
  operationRegistry,
  operations,
  scopedOperations,
  operationWriteTransaction,
} from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import {
  createGraphOperations,
  graphOperations,
  progressiveReadToolSchemas,
} from "../plugins/data/graph-operations/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { adrKind, createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { createEntityDatabase, databaseKind, entityDatabase } from "../plugins/entity/database/src/index.ts";
import { createEntityDirectory, directoryKind, entityDirectory } from "../plugins/entity/directory/src/index.ts";
import { createEntityDocument, documentKind, entityDocument } from "../plugins/entity/document/src/index.ts";
import { createEntityFile, entityFile, fileKind } from "../plugins/entity/file/src/index.ts";
import { createEntityGlossaryTerm, entityGlossaryTerm } from "../plugins/entity/glossary-term/src/index.ts";
import { createEntityModule, entityModule, moduleKind } from "../plugins/entity/module/src/index.ts";
import { accountKind, createEntityAccount, entityAccount } from "../plugins/entity/account/src/index.ts";
import { commitKind, createEntityCommit, entityCommit } from "../plugins/entity/commit/src/index.ts";
import { createEntityPerson, entityPerson } from "../plugins/entity/person/src/index.ts";
import { createEntityRepository, entityRepository, repositoryKind } from "../plugins/entity/repository/src/index.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityService, entityService } from "../plugins/entity/service/src/index.ts";
import { createEntitySoftwareSystem, entitySoftwareSystem } from "../plugins/entity/software-system/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { createEntitySymbol, entitySymbol, symbolKind } from "../plugins/entity/symbol/src/index.ts";
import { createEntityTable, entityTable, tableKind } from "../plugins/entity/table/src/index.ts";
import { createEntityUseCase, entityUseCase } from "../plugins/entity/use-case/src/index.ts";
import { createFillAgent, fillAgent } from "../plugins/fill/agent/src/index.ts";
import { createFillDbSchema, fillDbSchema } from "../plugins/fill/db-schema/src/index.ts";
import { createFillMarkdown, fillMarkdown } from "../plugins/fill/markdown/src/index.ts";
import { createFillRepo, fillRepo } from "../plugins/fill/repo/src/index.ts";
import { createAiPlatform } from "../plugins/platform/ai/src/index.ts";
import { createFill } from "../plugins/platform/fill/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createWorkspace, workspaceOperations } from "../plugins/platform/workspace/src/index.ts";
import { workspaceSlotGrants } from "../test-support/storage-fixture.ts";
import { createWorkspaceStorage } from "../plugins/storage/workspace/src/index.ts";
import { createMemoryAiStorage } from "../plugins/storage/ai/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
export type MockRunFn = (ctx: {
  readonly open: AiProviderOpenInput;
  readonly observer: AiRunObserver;
  readonly signal: AbortSignal;
}) => Promise<AiRunResult>;
const RK = {
  repository: repositoryKind,
  directory: directoryKind,
  file: fileKind,
  module: moduleKind,
  symbol: symbolKind,
  account: accountKind,
  commit: commitKind,
};
import {
  ADR_MATCH_RULES,
  DB_SCHEMA_TABLE_FIELDS,
  DB_SCHEMA_RELATIONS,
  MARKDOWN_RELATIONS,
  REPO_RELATIONS,
  documentKindRules,
} from "../apps/madarch/src/fill-kinds.ts";
const MK = { document: documentKind, adr: adrKind };
const DK = { repository: repositoryKind, file: fileKind, database: databaseKind, table: tableKind };
const act = [
  ["repository", entityRepository, createEntityRepository],
  ["directory", entityDirectory, createEntityDirectory],
  ["file", entityFile, createEntityFile],
  ["module", entityModule, createEntityModule],
  ["symbol", entitySymbol, createEntitySymbol],
  ["account", entityAccount, createEntityAccount],
  ["commit", entityCommit, createEntityCommit],
  ["person", entityPerson, createEntityPerson],
  ["document", entityDocument, createEntityDocument],
  ["adr", entityAdr, createEntityAdr],
  ["glossary-term", entityGlossaryTerm, createEntityGlossaryTerm],
  ["database", entityDatabase, createEntityDatabase],
  ["table", entityTable, createEntityTable],
  ["requirement", entityRequirement, createEntityRequirement],
  ["use-case", entityUseCase, createEntityUseCase],
  ["service", entityService, createEntityService],
  ["software-system", entitySoftwareSystem, createEntitySoftwareSystem],
  ["component", entityComponent, createEntityComponent],
] as const;
export const AGENT_PREFIXES: readonly string[] = act.map(([p]) => p);
const scopeOf = (c: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: c.workspaceId,
  subject: c.principal.id,
  revision: c.revision,
});
const [MOCK_DRIVER, AGENT_AI] = [aiProvider("mock"), aiFor("fill.agent")];
function mockDriverPlugin(runFn: MockRunFn, close = () => Promise.resolve()): Plugin {
  const provider: AiProvider = {
    driverId: "mock",
    open(openInput) {
      return Promise.resolve({
        run: (observer, signal) => runFn({ open: openInput, observer, signal }),
        cancel: () => Promise.resolve(),
        close,
      });
    },
  };
  return {
    manifest: { version: "0.1.0", id: "ai.mock", requires: [], provides: [MOCK_DRIVER] },
    setup: (ctx) => void ctx.provide(MOCK_DRIVER, provider),
  };
}
const grantsOf = (hasWs: boolean, entityPlugins: readonly Plugin[], hasGround = false) => ({
  "graph-operations": {
    read: [graph],
    provide: hasGround ? [graphOperations, operationWriteTransaction] : [graphOperations],
  },
  ...(hasWs ? workspaceSlotGrants : {}),
  "fill.agent": { read: [], provide: [fillAgent] },
  "ai-storage-memory": { read: [], provide: [aiStore] },
  "ai.mock": { read: [], provide: [MOCK_DRIVER] },
  "platform.ai": { read: [aiStore, MOCK_DRIVER], provide: [AGENT_AI] },
  "graph-storage-memory": { read: [], provide: [graphStorage] },
  "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
  ...Object.fromEntries(entityPlugins.map((pl) => [pl.manifest.id, { read: [graph], provide: pl.manifest.provides }])),
  "fill.repo": { read: [], provide: [fillRepo] },
  "fill.markdown": { read: [], provide: [fillMarkdown] },
  "fill.db-schema": { read: [], provide: [fillDbSchema] },
  "platform.fill": {
    read: [
      operations,
      operationRegistry,
      ...(hasGround ? [operationWriteTransaction] : []),
      fillRepo,
      fillMarkdown,
      fillDbSchema,
      fillAgent,
      AGENT_AI,
    ],
    provide: [{ name: "fill", version: "1.0.0" }],
  },
  operations: {
    read: [
      graphOperations,
      ...(hasWs ? [workspaceOperations] : []),
      ...(hasGround ? [entityStatement] : []),
      ...act.map(([, t]) => t),
    ],
    provide: [operations, operationRegistry, scopedOperations],
  },
});
function makeHost(opts?: { readonly permissions?: readonly string[]; readonly hasGround?: boolean }) {
  let state = {
    principal: { id: "alice" },
    workspaceId: "g-fill",
    revision: "1",
    permissions: opts?.permissions ?? [
      "ai.use",
      "graph.read",
      "graph.write",
      "fill.read",
      "fill.write",
      "workspace.read",
      "workspace.write",
      ...act.flatMap(([p]) => [`${p}.read`, `${p}.write`]),
      ...(opts?.hasGround ? ["statement.read", "statement.write"] : []),
    ],
    opaque: undefined,
    signal: new AbortController().signal,
  };
  const listeners = new Set<() => void>();
  return {
    current: () => state,
    subscribe: (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn)),
    update: (patch: Partial<typeof state>) => {
      state = { ...state, ...patch };
      for (const fn of listeners) fn();
    },
  };
}
type KOpts = {
  readonly ground?: NonNullable<Parameters<typeof createFill>[0]>["prepareStatement"];
  readonly permissions?: readonly string[];
  readonly policy?: AiPolicy;
  readonly workspaceStateFile?: string;
  readonly wrapAgent?: (plugin: Plugin) => Plugin;
  readonly wrapService?: (plugin: Plugin) => Plugin;
  readonly close?: () => Promise<void>;
  readonly wrapStore?: (plugin: Plugin) => Plugin;
  readonly providerAvailability?: (owner: string) => boolean;
};
const DEFAULT_POLICY: AiPolicy = { workspaceId: "g-fill", enabled: true, profileId: "p-mock", driverId: "mock" };
const NOW = () => "2026-12-20T00:00:00.000Z";
const makeWs = (file?: string) => {
  if (!file) return { plugins: [] as Plugin[], providers: [], has: false, lang: undefined };
  const storage = createWorkspaceStorage();
  const ws = createWorkspace({ stateFile: file, available: new Set() });
  const providers = [{ token: workspaceOperations, owner: "workspace", prefix: "workspace" }];
  return { plugins: [storage.plugin, ws.plugin], providers, has: true, lang: ws.contentLanguage };
};
const fillPlugins = (
  lang?: (ws: string) => string | undefined,
  wrapAgent?: (plugin: Plugin) => Plugin,
  ground?: NonNullable<Parameters<typeof createFill>[0]>["prepareStatement"],
) => [
  createFillRepo({ kinds: RK, relations: REPO_RELATIONS }),
  createFillMarkdown({
    kinds: MK,
    relations: MARKDOWN_RELATIONS,
    adrRules: ADR_MATCH_RULES,
    docKindRules: documentKindRules,
  }),
  createFillDbSchema({ kinds: DK, relations: DB_SCHEMA_RELATIONS, tableFields: DB_SCHEMA_TABLE_FIELDS }),
  wrapAgent ? wrapAgent(createFillAgent()) : createFillAgent(),
  createFill({
    resolveSource: resolveFixtureSource,
    producerTokens: [fillRepo, fillMarkdown, fillDbSchema],
    agentToken: fillAgent,
    readTools: progressiveReadToolSchemas(),
    now: NOW,
    ...(lang ? { resolveContentLanguage: lang } : {}),
    ...(ground ? { prepareStatement: ground, runDeterministic } : {}),
  }),
];
const wrapSvc = (p: string, pl: Plugin, fn?: (plugin: Plugin) => Plugin) => (p === "service" && fn ? fn(pl) : pl);
function createStore(opts: KOpts) {
  const s = createMemoryAiStorage([opts.policy ?? DEFAULT_POLICY]);
  return opts.wrapStore?.(s) ?? s;
}
export function makeKWithHost(runFn: MockRunFn, opts?: KOpts) {
  const [settings, host] = [
    opts ?? {},
    makeHost({ ...(opts?.permissions ? { permissions: opts.permissions } : {}), hasGround: Boolean(opts?.ground) }),
  ];
  const ws = makeWs(settings.workspaceStateFile);
  const resolveScope = settings.ground ? resolveGraphScope : scopeOf;
  const gOps = createGraphOperations({
    resolveScope,
    onAccessChange: () => () => {},
    ...(settings.ground ? { atomicWrites: true } : {}),
  });
  const actP = act.map(([p, token]) => ({ token, owner: p, prefix: p }));
  const stP = settings.ground ? [{ token: entityStatement, owner: "statement", prefix: "statement" }] : [];
  const providers = [
    { token: graphOperations, owner: "graph-operations", prefix: "graph" },
    ...ws.providers,
    ...actP,
    ...stP,
  ];
  const entityPlugins = [
    ...act.map(([p, , cr]) => wrapSvc(p, cr({ resolveScope, now: NOW }), settings.wrapService)),
    ...(settings.ground ? [createEntityStatement({ resolveScope, now: NOW })] : []),
  ];
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      createMemoryGraphStorage(),
      createGraph(undefined, settings.ground ? entityReferencePolicy : undefined),
      gOps,
      ...ws.plugins,
      ...entityPlugins,
      createOperations({
        host,
        validator: createContractValidator(),
        ruleHost: () => host,
        onReceipt: { append: () => undefined },
        providers,
        allowRegistration: true,
        providerAvailability: () => settings.providerAvailability ?? (() => true),
      }),
      createStore(settings),
      mockDriverPlugin(runFn, settings.close),
      createAiPlatform({ host, consumers: ["fill.agent"], driverIds: ["mock"] }),
      ...fillPlugins(ws.lang, settings.wrapAgent, settings.ground),
    ],
    grants: grantsOf(ws.has, entityPlugins, Boolean(settings.ground)),
  });
  return { kernel, host };
}
