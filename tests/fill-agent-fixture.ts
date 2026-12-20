import { resolveFixtureSource } from "./fill-source-fixture.ts";
import { createFillAgent, fillAgent, type AgentRunner } from "../plugins/fill/agent/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityUseCase, entityUseCase } from "../plugins/entity/use-case/src/index.ts";
import { createEntityService, entityService } from "../plugins/entity/service/src/index.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { graph, graphStorage } from "../packages/contracts/graph/src/index.ts";
import { operationRegistry, operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { adrKind, createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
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
import { createEntitySymbol, entitySymbol, symbolKind } from "../plugins/entity/symbol/src/index.ts";
import { createEntityTable, entityTable, tableKind, writesTableRelation } from "../plugins/entity/table/src/index.ts";
import { createFillDbSchema, fillDbSchema } from "../plugins/fill/db-schema/src/index.ts";
import { createFillMarkdown, fillMarkdown } from "../plugins/fill/markdown/src/index.ts";
import { createFillRepo, fillRepo } from "../plugins/fill/repo/src/index.ts";
import { createFill } from "../plugins/platform/fill/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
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
const grantsOf = (act: (typeof ENT | typeof SEMANTIC)[number][], agent: boolean) => ({
  "graph-operations": { read: [graph.name], provide: [graphOperations.name] },
  "fill.agent": { read: [operations.name], provide: [fillAgent.name] },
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
      ...(agent ? [fillAgent.name] : []),
    ],
    provide: ["fill"],
  },
  operations: {
    read: [graphOperations.name, ...act.map(([, t]) => t.name)],
    provide: [operations.name, operationRegistry.name],
  },
});
const fillOrchestrator = (now: () => string) =>
  createFill({
    resolveSource: resolveFixtureSource,
    producerTokens: [fillRepo, fillMarkdown, fillDbSchema],
    requiredProducerTokens: [fillAgent],
    now,
  });
export function makeK(runner: AgentRunner) {
  const perms = ["graph.read", "fill.read", "fill.write", ...act.flatMap(([p]) => [`${p}.read`, `${p}.write`])];
  const host = {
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
      createFillRepo({ kinds: RK, relations: { moduleFolder: moduleFolderRelation } }),
      createFillMarkdown({ kinds: MK }),
      createFillDbSchema({ kinds: DK, relations: { writesTable: writesTableRelation } }),
      createFillAgent(runner),
      fillOrchestrator(now),
    ],
    grants: grantsOf(act, true),
  });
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
