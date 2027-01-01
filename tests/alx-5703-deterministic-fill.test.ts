import { z } from "zod";
import { graphValue } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { fillRun } from "../test-support/fill-test-operations.ts";
import { resolveFixtureSource } from "./fill-source-fixture.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { graph, graphStorage, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import { operationRegistry, operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { accountKind, createEntityAccount, entityAccount } from "../plugins/entity/account/src/index.ts";
import { commitKind, createEntityCommit, entityCommit } from "../plugins/entity/commit/src/index.ts";
import { createEntityDirectory, directoryKind, entityDirectory } from "../plugins/entity/directory/src/index.ts";
import { createEntityFile, entityFile, fileKind } from "../plugins/entity/file/src/index.ts";
import { createEntityModule, entityModule, moduleKind } from "../plugins/entity/module/src/index.ts";
import { createEntityRepository, entityRepository, repositoryKind } from "../plugins/entity/repository/src/index.ts";
import { createEntitySymbol, entitySymbol, symbolKind } from "../plugins/entity/symbol/src/index.ts";
import { createFillRepo, fillRepo } from "../plugins/fill/repo/src/index.ts";
import { createFill } from "../plugins/platform/fill/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

const ENT = [
  ["repository", repositoryKind, entityRepository, createEntityRepository],
  ["directory", directoryKind, entityDirectory, createEntityDirectory],
  ["file", fileKind, entityFile, createEntityFile],
  ["module", moduleKind, entityModule, createEntityModule],
  ["symbol", symbolKind, entitySymbol, createEntitySymbol],
  ["account", accountKind, entityAccount, createEntityAccount],
  ["commit", commitKind, entityCommit, createEntityCommit],
] as const;

import { resolveScope as scopeOf, runDeterministic } from "../apps/madarch/src/graph-wiring.ts";

const run = defineEntityTestOperation(
  fillRun.name,
  z.object({
    outcome: z.string(),
    value: z.object({
      status: z.string(),
      problems: graphValue.array(),
      nodes: z.array(z.object({ kind: z.string(), status: z.string() })),
    }),
  }),
);

void test("deterministic fill.run commits code.repository and code.module under automation:manual scope", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-alx5703-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "demo-app" }));
  fs.writeFileSync(path.join(dir, "index.ts"), "export const hello = 1;\n");
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
  git("init");
  git("config", "user.name", "Alice");
  git("config", "user.email", "alice@example.com");
  git("add", ".");
  git("commit", "-m", "init");

  const perms = ["graph.read", "fill.read", "fill.write", ...ENT.flatMap(([p]) => [`${p}.read`, `${p}.write`])];
  const host = {
    current: () => ({
      principal: { id: "alice" },
      actor: { id: "alice", kind: "user" as const, name: "Alice" },
      via: "automation:manual" as const,
      workspaceId: "g-5703",
      revision: "1",
      permissions: perms,
      opaque: undefined,
      signal: new AbortController().signal,
    }),
    subscribe: () => () => {},
  };

  const now = () => "2026-12-29T17:00:00.000Z";
  const k = createKernel({
    plugins: [
      createMemoryGraphStorage(),
      createGraph(),
      ...ENT.map(([, , , cr]) => cr({ resolveScope: scopeOf, now })),
      createOperations({
        validator: createContractValidator(),
        host,
        providers: ENT.map(([p, , token]) => ({ token, owner: p, prefix: p })),
        allowRegistration: true,
      }),
      createFillRepo({
        kinds: {
          repository: repositoryKind,
          directory: directoryKind,
          file: fileKind,
          module: moduleKind,
          symbol: symbolKind,
          account: accountKind,
          commit: commitKind,
        },
        relations: {
          moduleFolder: "code.module-folder",
          contains: "contains",
          imports: "imports",
          authoredBy: "authoredBy",
          commit: "commit",
        },
      }),
      createFill({ resolveSource: resolveFixtureSource, producerTokens: [fillRepo], now, runDeterministic }),
    ],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      ...Object.fromEntries(
        ENT.map(([p, kind, t]) => [
          `system.entity.${p}`,
          { read: [graph], provide: [{ ...t, extensions: [{ slot: "entity", id: kind }] }] },
        ]),
      ),
      "fill.repo": { read: [], provide: [fillRepo] },
      "platform.fill": {
        read: [operations, operationRegistry, fillRepo],
        provide: [{ name: "fill", version: "1.0.0" }],
      },
      operations: { read: ENT.map(([, , t]) => t), provide: [operations, operationRegistry] },
    },
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
  });

  await k.start();
  try {
    const res = await k.use(operations, (o) =>
      run.call(o, { source: { kind: "git-repo", path: dir }, requestId: "r-5703" }),
    );
    assert.equal(res.outcome, "committed");
    assert.equal(res.value.status, "completed");
    assert.deepEqual(res.value.problems, []);
    for (const kind of [repositoryKind, fileKind, moduleKind, symbolKind, accountKind, commitKind]) {
      const node = res.value.nodes.find((n) => n.kind === kind);
      assert.equal(node?.status, "done", `expected ${kind} to be done, got ${node?.status}`);
    }
  } finally {
    await k.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("resolveScope grants trustedDeterministicImport only for built-in deterministic extractors and non-external audits", async () => {
  const base = {
    workspaceId: "g-5703-scope",
    principal: { id: "alice" },
    revision: "1",
  };
  const autoAudit: NonNullable<OperationContext["audit"]> = {
    actor: { id: "rule-1", kind: "automation", name: "Fill" },
    via: "automation:manual",
    effectivePrincipal: { id: "alice", revision: "1", scope: { permissions: [] } },
    runId: "run-1",
  };

  // Positive: built-in deterministic extractor under automation:* gets trustedDeterministicImport and preserves causedBy
  await runDeterministic("repo", async () => {
    const scope = scopeOf({ ...base, audit: autoAudit });
    assert.equal(scope.trustedDeterministicImport, true);
    assert.equal(scope.audit?.via, "system");
    assert.equal(scope.audit?.actor.kind, "system");
    assert.equal(scope.audit?.causedBy?.via, "automation:manual");
    assert.equal(scope.audit?.causedBy?.actor.id, "rule-1");
  });

  // Negative: AI/unknown producer ID never gets trustedDeterministicImport
  await runDeterministic("agent", async () => {
    const scope = scopeOf({ ...base, audit: autoAudit });
    assert.equal((scope as { trustedDeterministicImport?: boolean }).trustedDeterministicImport, undefined);
    assert.equal(scope.audit?.via, "automation:manual");
  });

  // Negative: cli/mcp/webhook audits never get trustedDeterministicImport or rewritten audit even inside scope
  for (const via of ["cli", "mcp", "webhook"] as const) {
    await runDeterministic("repo", async () => {
      const extAudit: NonNullable<OperationContext["audit"]> = {
        actor: { id: "ext", kind: "user", name: "External" },
        via,
        effectivePrincipal: { id: "alice", revision: "1", scope: { permissions: [] } },
      };
      const scope = scopeOf({ ...base, audit: extAudit });
      assert.equal((scope as { trustedDeterministicImport?: boolean }).trustedDeterministicImport, undefined);
      assert.equal(scope.audit?.via, via);
      assert.equal(scope.audit?.actor.id, "ext");
    });
  }

  // Negative: outside runDeterministic scope, automation:* never gets trustedDeterministicImport
  const outside = scopeOf({ ...base, audit: autoAudit });
  assert.equal((outside as { trustedDeterministicImport?: boolean }).trustedDeterministicImport, undefined);
  assert.equal(outside.audit?.via, "automation:manual");
});
