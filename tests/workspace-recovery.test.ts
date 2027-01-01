import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { z } from "zod";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { entityRegressionCalls } from "../test-support/entity-regression-operations.ts";
import { startOperations } from "../test-support/start-flow-operations.ts";
import { browserWorkspaceOps } from "../test-support/browser-workspace-operations.ts";
import { workspaceState } from "../packages/contracts/workspace-state/src/index.ts";
import { network } from "../packages/contracts/network/src/index.ts";
import { marketplaceCatalog } from "../packages/contracts/marketplace/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createMarketplace, marketplaceOperations } from "../plugins/platform/marketplace/src/index.ts";
import { createMarketplaceStorage } from "../plugins/storage/marketplace/src/index.ts";
import { createNetwork } from "../plugins/platform/network/src/index.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createWorkspace, workspaceOperations } from "../plugins/platform/workspace/src/index.ts";
import { createWorkspaceStorage } from "../plugins/storage/workspace/src/index.ts";

const makeTempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const mf = { name: "marketplace.files", version: "1.0.0" };

function makeHost(permissions: string[], workspaceId: string) {
  const signal = new AbortController().signal;
  let active = workspaceId;
  const listeners = new Set<(c?: { workspaceId?: string }) => void>();
  return {
    current: () =>
      Object.freeze({
        principal: Object.freeze({ id: "owner" }),
        workspaceId: active,
        revision: "1",
        permissions: Object.freeze([...permissions]),
        opaque: undefined,
        signal,
      }),
    subscribe: (listener: (c?: { workspaceId?: string }) => void) => (
      listeners.add(listener),
      () => {
        listeners.delete(listener);
      }
    ),
    setWorkspace: (workspace: { id: string }) => {
      const prev = active;
      active = workspace.id;
      for (const listener of listeners) listener({ workspaceId: prev });
    },
  };
}

const grants = {
  network: { provide: [network] },
  "workspace-storage": { provide: [workspaceState] },
  "marketplace-storage": { read: [], provide: [mf] },
  marketplace: {
    read: [network, mf],
    provide: [marketplaceOperations, marketplaceCatalog],
  },
  workspace: {
    read: [marketplaceCatalog, workspaceState],
    provide: [workspaceOperations],
  },
  operations: { read: [workspaceOperations], provide: [operations] },
};
const updateSettings = defineEntityTestOperation("workspace.update-settings", graphRow);
const currentWorkspace = defineEntityTestOperation(
  "workspace.current",
  z.object({
    workspace: z.object({ contentLanguage: z.string() }),
  }),
);
const savedWorkspaces = z.object({ workspaces: z.array(z.object({ contentLanguage: z.string().nullable() })) });

async function bootRecovery(dir: string, workspaceId: string) {
  const host = makeHost(["workspace.read", "workspace.write"], workspaceId);
  const storage = createWorkspaceStorage();
  const workspace = createWorkspace({
    stateFile: path.join(dir, "workspaces.json"),
    available: new Set(["graph"]),
    onActiveChange: host.setWorkspace,
  });
  const kernel = createKernel({
    plugins: [
      createNetwork(),
      createMarketplaceStorage().plugin,
      createMarketplace({ pluginsRoot: "", builtin: { templates: [], plugins: [] } }).plugin,
      storage.plugin,
      workspace.plugin,
      createOperations({
        validator: createContractValidator(),
        host,
        providers: [{ token: workspaceOperations, owner: "workspace", prefix: "workspace" }],
        providerAvailability: (id) => {
          const enabled = workspace.enabledPlugins(id);
          return (owner) => (owner === "graph" ? Boolean(enabled?.has("graph")) : true);
        },
      }),
    ],
    grants,
  });
  await kernel.start();
  const call = entityRegressionCalls(kernel);
  return { kernel, call, workspace };
}

void test("corrupted contentLanguage does not block list, plugin checks, or API repair", async () => {
  const dir = makeTempDir("madarch-corrupt-lang-");
  const file = path.join(dir, "workspaces.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      lastWorkspaceId: "corrupt",
      workspaces: [
        { id: "corrupt", name: "Corrupt", contentLanguage: null, plugins: ["graph"], createdAt: "t1", updatedAt: "t1" },
        { id: "other", name: "Other", contentLanguage: "ru", plugins: ["graph"], createdAt: "t1", updatedAt: "t1" },
      ],
    }),
  );
  const env = await bootRecovery(dir, "corrupt");
  try {
    const listed = await env.call(startOperations.list, {});
    assert.deepEqual(
      listed.workspaces.map((w) => [w.id, w.contentLanguage]),
      [
        ["corrupt", "en"],
        ["other", "ru"],
      ],
    );
    assert.deepEqual([...(env.workspace.enabledPlugins("corrupt") ?? [])], ["graph"]);
    await env.call(browserWorkspaceOps.updatePlugins, { disable: ["graph"] });
    const rawBefore = savedWorkspaces.parse(JSON.parse(fs.readFileSync(file, "utf8")));
    assert.equal(rawBefore.workspaces[0]?.contentLanguage, null);
    await env.call(updateSettings, { contentLanguage: "x-team" });
    await env.call(startOperations.open, { workspaceId: "corrupt" });
    const cur = await env.call(currentWorkspace, {});
    assert.equal(cur.workspace.contentLanguage, "x-team");
  } finally {
    await env.kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("workspace.open validates record before saving lastWorkspaceId", async () => {
  const dir = makeTempDir("madarch-open-invalid-");
  const file = path.join(dir, "workspaces.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      lastWorkspaceId: "good",
      workspaces: [
        { id: "good", name: "Good", contentLanguage: "en", plugins: [], createdAt: "t1", updatedAt: "t1" },
        { id: "bad", name: "Bad", contentLanguage: null, plugins: [], createdAt: "t1", updatedAt: "t1" },
      ],
    }),
  );
  const env = await bootRecovery(dir, "good");
  try {
    await assert.rejects(() => env.call(startOperations.open, { workspaceId: "bad" }));
    assert.equal(env.workspace.lastWorkspaceId(), "good");
    const disk = JSON.parse(fs.readFileSync(file, "utf8")) as { lastWorkspaceId: string };
    assert.equal(disk.lastWorkspaceId, "good");
  } finally {
    await env.kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("workspace transact recovers dead-pid and expired locks while keeping active locks", () => {
  const dir = makeTempDir("madarch-lock-");
  const file = path.join(dir, "workspaces.json");
  const lock = `${file}.lock`;
  const { storage } = createWorkspaceStorage();
  try {
    const exited = spawnSync(process.execPath, ["-e", ""]);
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, "owner.json"), JSON.stringify({ pid: exited.pid, createdAt: Date.now() }));
    assert.equal(
      storage.transact(file, () => "recovered-pid"),
      "recovered-pid",
    );
    assert.equal(fs.existsSync(lock), false);
    fs.mkdirSync(lock);
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, old, old);
    assert.equal(
      storage.transact(file, () => "recovered-age"),
      "recovered-age",
    );
    assert.equal(fs.existsSync(lock), false);
    storage.transact(file, () => {
      assert.throws(() => storage.transact(file, () => "nested"));
      assert.equal(fs.existsSync(lock), true);
    });
    assert.equal(fs.existsSync(lock), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
