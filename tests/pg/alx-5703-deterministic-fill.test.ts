import { graphRow } from "../../packages/contracts/graph/src/index.ts";
import { entityTestOperations } from "../../test-support/entity-test-operations.ts";
import { automationTestOps as automation } from "../../test-support/automation-test-operations.ts";
import { fixtureFillRun as fill, fixtureFillOperations } from "../../test-support/fill-test-operations.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { eventLog } from "../../packages/contracts/event-log/src/index.ts";
import {
  operationRegistry,
  operations,
  scopedOperations,
  type Operations,
} from "../../packages/contracts/operations/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { entityExtensions } from "../../packages/entity-runtime/src/index.ts";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { startAutomationRun } from "../../plugins/platform/automation-operations/src/index.ts";
import { createAutomationRule } from "../../plugins/platform/automation-operations/src/write-operations.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { buildRuntimeWiring } from "../../apps/madarch/src/graph-wiring.ts";
import { readHost } from "../../apps/madarch/src/host.ts";
import { PG_URL } from "./pg-helpers.ts";

const ENT_PREFIXES = ["repository", "directory", "file", "module", "symbol", "account", "commit"] as const;

function makeGitRepo(rootDir: string, name: string): string {
  const dir = path.join(rootDir, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name }));
  fs.writeFileSync(path.join(dir, "index.ts"), "export const hello = 1;\n");
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
  git("init");
  git("config", "user.name", "Alice");
  git("config", "user.email", "alice@example.com");
  git("add", ".");
  git("commit", "-m", "init");
  return dir;
}

async function waitForRun(ops: Operations, runId: string) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const detail = await automation.getRun.call(ops, { id: runId });
    if (detail.run.finishedAt) return detail;
    await Bun.sleep(100);
  }
  assert.fail("Automation worker did not finish in time");
}

function makeKernel(ws: string) {
  const host = readHost({
    MADARCH_HOST_ACCESS: JSON.stringify({
      workspaceId: ws,
      principal: { id: "pg-5703-actor" },
      revision: "1",
      permissions: [
        "automation.read",
        "automation.write",
        "fill.read",
        "fill.write",
        "graph.read",
        ...ENT_PREFIXES.flatMap((p) => [`${p}.read`, `${p}.write`]),
      ],
    }),
  });
  const registry: { kernel?: ReturnType<typeof createKernel> } = {};
  const { g, start, ops } = buildRuntimeWiring(host, "postgres", false, {
    worker: true,
    eventRegistry: () => registry.kernel?.events() ?? [],
  });
  const k = createKernel({
    plugins: [createPostgres({ connectionString: PG_URL, eventLog: true }), ...g.plugins, ...start.plugins, ops],
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    grants: {
      postgres: { read: [], provide: [storage, eventLog] },
      ...g.grants,
      ...start.grants,
      operations: {
        read: [...g.opReads, ...start.opReads],
        provide: [operations, operationRegistry, scopedOperations],
      },
    },
  });
  registry.kernel = k;
  return k;
}

async function assertForgedExternalWriteRejected(opsSvc: Operations) {
  const ev = {
    source: "forged-repo",
    path: "package.json",
    commitSha: "0".repeat(40),
    verifiedAt: new Date().toISOString(),
    lineStart: 1,
    lineEnd: 1,
    digest: "a".repeat(64),
  };
  const forged = await fixtureFillOperations("repository").upsert.call(opsSvc, {
    requestId: "forged-ext-1",
    name: "forged-repo",
    fillMode: "deterministic",
    evidence: ev,
  });
  assert.equal(forged.outcome, "rolled_back", `Forged deterministic write must roll back: ${JSON.stringify(forged)}`);
  assert.equal(
    Array.isArray(forged.gaps) ? graphRow.safeParse(forged.gaps[0]).data?.code : undefined,
    "unverified_evidence",
  );
}

async function verifyDeterministicAutomationRun(opsSvc: Operations) {
  const webOps = opsSvc.forWeb?.() ?? opsSvc;
  const rule = await createAutomationRule.call(webOps, {
    name: "Deterministic Fill",
    trigger: { manual: true },
    enabled: true,
    operation: fill.dispatch.name,
    input: { source: { kind: "git-repo", revision: "HEAD" }, producers: ["repo"] },
  });
  const queued = await startAutomationRun.call(webOps, { id: rule.value.ruleId, revision: rule.value.revision });
  assert.equal(queued.value.status, "queued");
  const detail = await waitForRun(opsSvc, queued.value.runId);
  assert.equal(detail.run.status, "completed", JSON.stringify(detail.run));
  const repos = await entityTestOperations("repository").list.call(opsSvc, {});
  const accounts = await entityTestOperations("account").list.call(opsSvc, {});
  assert.ok(repos.items.length >= 1, "Expected at least one committed code.repository");
  assert.ok(accounts.items.length >= 1, "Expected at least one committed org.account");
}

void test(
  "ALX-5703: deterministic fill via automation.run.start commits account + repository on clean PostgreSQL and rejects forged external fillMode",
  { timeout: 30_000 },
  async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-alx5703-pg-"));
    const prevSourceRoot = process.env.MADARCH_FILL_SOURCE_ROOT;
    const prevDisabled = process.env.MADARCH_FILL_DISABLED;
    try {
      process.env.MADARCH_FILL_SOURCE_ROOT = makeGitRepo(tmpRoot, "demo-app");
      process.env.MADARCH_FILL_DISABLED = "agent";
      const k = makeKernel(crypto.randomUUID());
      await k.start();
      try {
        await k.use(operations, async (opsSvc) => {
          await verifyDeterministicAutomationRun(opsSvc);
          await assertForgedExternalWriteRejected(opsSvc);
        });
      } finally {
        await k.stop();
      }
    } finally {
      if (prevSourceRoot === undefined) delete process.env.MADARCH_FILL_SOURCE_ROOT;
      else process.env.MADARCH_FILL_SOURCE_ROOT = prevSourceRoot;
      if (prevDisabled === undefined) delete process.env.MADARCH_FILL_DISABLED;
      else process.env.MADARCH_FILL_DISABLED = prevDisabled;
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  },
);
