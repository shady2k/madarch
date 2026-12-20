import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  aiFor,
  aiProvider,
  aiStore,
  type AiPolicy,
  type AiProvider,
  type AiProviderOpenInput,
  type AiTurnInput,
  type AiTurnResult,
} from "../packages/contracts/ai/src/index.ts";
import { graph, graphStorage } from "../packages/contracts/graph/src/index.ts";
import { operationRegistry, operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { adrKind, createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { createEntityDatabase, databaseKind, entityDatabase } from "../plugins/entity/database/src/index.ts";
import { createEntityDirectory, directoryKind, entityDirectory } from "../plugins/entity/directory/src/index.ts";
import { createEntityDocument, documentKind, entityDocument } from "../plugins/entity/document/src/index.ts";
import { createEntityFile, entityFile, fileKind } from "../plugins/entity/file/src/index.ts";
import {
  createEntityGlossaryTerm,
  entityGlossaryTerm,
  glossaryTermKind,
} from "../plugins/entity/glossary-term/src/index.ts";
import {
  createEntityModule,
  entityModule,
  moduleFolderRelation,
  moduleKind,
} from "../plugins/entity/module/src/index.ts";
import { createEntityPerson, entityPerson, personKind } from "../plugins/entity/person/src/index.ts";
import { createEntityRepository, entityRepository, repositoryKind } from "../plugins/entity/repository/src/index.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityService, entityService } from "../plugins/entity/service/src/index.ts";
import { createEntitySymbol, entitySymbol, symbolKind } from "../plugins/entity/symbol/src/index.ts";
import { createEntityTable, entityTable, tableKind, writesTableRelation } from "../plugins/entity/table/src/index.ts";
import { createEntityUseCase, entityUseCase } from "../plugins/entity/use-case/src/index.ts";
import { createFillAgent, fillAgent } from "../plugins/fill/agent/src/index.ts";
import { createFillDbSchema, fillDbSchema } from "../plugins/fill/db-schema/src/index.ts";
import { createFillMarkdown, fillMarkdown } from "../plugins/fill/markdown/src/index.ts";
import { createFillRepo, fillRepo } from "../plugins/fill/repo/src/index.ts";
import { createAiPlatform } from "../plugins/platform/ai/src/index.ts";
import { createFill } from "../plugins/platform/fill/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryAiStorage } from "../plugins/storage/ai/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

export type MockTurnFn = (ctx: {
  readonly open: AiProviderOpenInput;
  readonly input: AiTurnInput;
  readonly maxTotalTokens: number;
  readonly signal: AbortSignal;
}) => Promise<AiTurnResult>;

const RK = {
  repository: repositoryKind,
  directory: directoryKind,
  file: fileKind,
  module: moduleKind,
  symbol: symbolKind,
  person: personKind,
};
const MK = { document: documentKind, adr: adrKind, term: glossaryTermKind };
const DK = { repository: repositoryKind, file: fileKind, database: databaseKind, table: tableKind };
const ENT = [
  ["repository", entityRepository, createEntityRepository],
  ["directory", entityDirectory, createEntityDirectory],
  ["file", entityFile, createEntityFile],
  ["module", entityModule, createEntityModule],
  ["symbol", entitySymbol, createEntitySymbol],
  ["person", entityPerson, createEntityPerson],
  ["document", entityDocument, createEntityDocument],
  ["adr", entityAdr, createEntityAdr],
  ["glossary-term", entityGlossaryTerm, createEntityGlossaryTerm],
  ["database", entityDatabase, createEntityDatabase],
  ["table", entityTable, createEntityTable],
] as const;
const SEMANTIC = [
  ["requirement", entityRequirement, createEntityRequirement],
  ["use-case", entityUseCase, createEntityUseCase],
  ["service", entityService, createEntityService],
  ["component", entityComponent, createEntityComponent],
] as const;
const act = [...ENT, ...SEMANTIC];
const scopeOf = (c: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: c.workspaceId,
  subject: c.principal.id,
  revision: c.revision,
});
const MOCK_DRIVER = aiProvider("mock");
const AGENT_AI = aiFor("fill.agent");

function mockDriverPlugin(turnFn: MockTurnFn): Plugin {
  const provider: AiProvider = {
    driverId: "mock",
    open(openInput) {
      return Promise.resolve({
        turn: (input, { maxTotalTokens }, signal) => turnFn({ open: openInput, input, maxTotalTokens, signal }),
        close: () => Promise.resolve(),
      });
    },
  };
  return {
    manifest: { id: "ai.mock", requires: [], provides: [MOCK_DRIVER.name] },
    setup(ctx) {
      ctx.provide(MOCK_DRIVER, provider);
    },
  };
}

const grantsOf = () => ({
  "graph-operations": { read: [graph.name], provide: [graphOperations.name] },
  "fill.agent": { read: [], provide: [fillAgent.name] },
  "ai-storage-memory": { read: [], provide: [aiStore.name] },
  "ai.mock": { read: [], provide: [MOCK_DRIVER.name] },
  "platform.ai": { read: [aiStore.name, MOCK_DRIVER.name], provide: [AGENT_AI.name] },
  "graph-storage-memory": { read: [], provide: [graphStorage.name] },
  "system.graph": { read: [graphStorage.name], provide: [graph.name] },
  ...Object.fromEntries(act.map(([p, t]) => [`system.entity.${p}`, { read: [graph.name], provide: [t.name] }])),
  "fill.repo": { read: [], provide: [fillRepo.name] },
  "fill.markdown": { read: [], provide: [fillMarkdown.name] },
  "fill.db-schema": { read: [], provide: [fillDbSchema.name] },
  "platform.fill": {
    read: [
      operations.name,
      operationRegistry.name,
      fillRepo.name,
      fillMarkdown.name,
      fillDbSchema.name,
      fillAgent.name,
      AGENT_AI.name,
    ],
    provide: ["fill"],
  },
  operations: {
    read: [graphOperations.name, ...act.map(([, t]) => t.name)],
    provide: [operations.name, operationRegistry.name],
  },
});

function makeHost(opts?: { readonly permissions?: readonly string[] }) {
  const perms = opts?.permissions ?? ["ai.use", "graph.read", "fill.read", "fill.write", ...act.flatMap(([p]) => [`${p}.read`, `${p}.write`])];
  return {
    current: () => ({
      principal: { id: "alice" },
      workspaceId: "g-fill",
      revision: "1",
      permissions: perms,
      opaque: undefined,
      signal: new AbortController().signal,
    }),
    subscribe: () => () => {},
  };
}

export function makeK(
  turnFn: MockTurnFn,
  opts?: { readonly permissions?: readonly string[]; readonly policy?: AiPolicy },
) {
  const host = makeHost(opts);
  const policy: AiPolicy = opts?.policy ?? { workspaceId: "g-fill", enabled: true, profileId: "p-mock", driverId: "mock" };
  const now = () => "2026-12-20T00:00:00.000Z";
  return createKernel({
    plugins: [
      createMemoryGraphStorage(),
      createGraph(),
      createGraphOperations({ resolveScope: scopeOf, onAccessChange: () => () => {} }),
      ...act.map(([, , cr]) => cr({ resolveScope: scopeOf, now })),
      createOperations({
        host,
        providers: [
          { token: graphOperations, owner: "graph-operations", prefix: "graph" },
          ...act.map(([p, token]) => ({ token, owner: p, prefix: p })),
        ],
        allowRegistration: true,
      }),
      createMemoryAiStorage([policy]),
      mockDriverPlugin(turnFn),
      createAiPlatform({ host, consumers: ["fill.agent"], driverIds: ["mock"] }),
      createFillRepo({ kinds: RK, relations: { moduleFolder: moduleFolderRelation } }),
      createFillMarkdown({ kinds: MK }),
      createFillDbSchema({ kinds: DK, relations: { writesTable: writesTableRelation } }),
      createFillAgent(),
      createFill({ producerTokens: [fillRepo, fillMarkdown, fillDbSchema], agentToken: fillAgent, now }),
    ],
    grants: grantsOf(),
  });
}

export async function withMdFixture(turnFn: MockTurnFn, run: (ops: Operations, dir: string) => Promise<void>) {
  const fx = makeMdFixture();
  const k = makeK(turnFn);
  await k.start();
  try {
    await k.use(operations, (ops) => run(ops, fx.dir));
  } finally {
    await k.stop();
    fx.cleanup();
  }
}

export function makeMdFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-md-"));
  const put = (r: string, c: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, r)), { recursive: true });
    fs.writeFileSync(path.join(dir, r), c, "utf8");
  };
  put(
    "README.md",
    "---\ntitle: README\n---\n\nThe graph stores nodes. Readers search nodes. The store module implements the search requirement.\n",
  );
  put("src/store.ts", "export function search() { return []; }\n");
  put("docs/adr/adr-0001.md", "---\nstatus: accepted\n---\n# ADR-0001\n\n## Context\nC.\n\n## Decision\nD.\n");
  put("docs/glossary.md", "# Glossary\n\n- **Graph**: Nodes.\n");
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { stdio: "ignore" });
  git("init");
  git("config", "user.name", "Alice");
  git("config", "user.email", "alice@example.com");
  git("add", ".");
  git("commit", "-m", "fx");
  return {
    dir,
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
