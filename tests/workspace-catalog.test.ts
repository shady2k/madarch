import { readHost } from "../apps/madarch/src/host.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { defineOperation, operations } from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createWorkspace, workspaceOperations } from "../plugins/platform/workspace/src/index.ts";
import { marketplaceCatalog } from "../packages/contracts/marketplace/src/index.ts";
import {
  workspaceState,
  type WorkspaceDiskState,
  type WorkspaceStateStore,
} from "../packages/contracts/workspace-state/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createWorkspaceStorage } from "../plugins/storage/workspace/src/index.ts";

const workspaceCreate = defineOperation<{ name: string; template?: string }, { outcome: "committed" }>(
  "workspace.create",
  (raw) => {
    assert.ok(raw && typeof raw === "object" && "outcome" in raw && raw.outcome === "committed");
    return { outcome: raw.outcome };
  },
);

const builtin = () => ({
  templates: [
    {
      id: "dev-workspace",
      builtin: true,
      plugins: [],
      kind: "template" as const,
      source: "builtin",
      title: "Dev Workspace",
      description: "",
      category: "preset",
      packageName: "@madarch/plugin-dev-workspace",
    },
  ],
  plugins: [],
});

function makeKernel(
  workspace: ReturnType<typeof createWorkspace>,
  setRevoke: (dispose: () => void | Promise<void>) => void,
  host = readHost({}, true),
  read: Plugin["manifest"]["provides"] = [marketplaceCatalog],
  storagePlugin: Plugin = createWorkspaceStorage().plugin,
) {
  return createKernel({
    plugins: [
      {
        manifest: { version: "0.1.0", id: "catalog", requires: [], provides: [marketplaceCatalog] },
        setup(ctx) {
          setRevoke(ctx.provide(marketplaceCatalog, { builtin, catalog: () => Promise.resolve(builtin()) }));
        },
      },
      storagePlugin,
      workspace.plugin,
      createOperations({
        validator: createContractValidator(),
        host,
        providers: [{ token: workspaceOperations, owner: "workspace", prefix: "workspace" }],
      }),
    ],
    grants: {
      catalog: { provide: [marketplaceCatalog] },
      "workspace-storage": { provide: [{ name: "workspace.state", version: "1.0.0" }] },
      workspace: { read: [workspaceState, ...read], provide: [workspaceOperations] },
      operations: { read: [workspaceOperations], provide: [operations] },
    },
  });
}

function makeCatalogKernel(storeFile: string, host: ReturnType<typeof readHost>) {
  const workspace = createWorkspace({
    stateFile: storeFile,
    available: new Set(["dev-workspace"]),
    onActiveChange: ({ id }) => {
      host.setWorkspace(id, true);
    },
  });
  let revoke: (() => void | Promise<void>) | undefined;
  const kernel = makeKernel(
    workspace,
    (dispose) => {
      revoke = dispose;
    },
    host,
  );
  return { kernel, revoke: () => revoke };
}

void test("workspace composition rejects a revoked marketplace catalog before persisting", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ws-no-catalog-"));
  const storeFile = path.join(dir, "workspaces.json");
  const { kernel, revoke } = makeCatalogKernel(storeFile, readHost({}, true));
  try {
    await kernel.start();
    await kernel.use(operations, async (ops) => {
      await workspaceCreate.call(ops, { name: "Allowed", template: "dev-workspace" });
      await workspaceCreate.call(ops, { name: "Current" });
      const before = fs.readFileSync(storeFile, "utf8");
      const dispose = revoke();
      assert.ok(dispose);
      await dispose();
      const openWorkspace = defineOperation<{ workspaceId: string }, undefined>("workspace.open", () => undefined);
      const updatePlugins = defineOperation<{ template: string }, undefined>(
        "workspace.update-plugins",
        () => undefined,
      );
      await assert.rejects(
        workspaceCreate.call(ops, { name: "Denied", template: "dev-workspace" }),
        /Operation failed/,
      );
      await assert.rejects(openWorkspace.call(ops, { workspaceId: "allowed" }), /Operation failed/);
      await assert.rejects(updatePlugins.call(ops, { template: "dev-workspace" }), /Operation failed/);
      assert.equal(fs.readFileSync(storeFile, "utf8"), before);
    });
  } finally {
    await kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("workspace admission requires the catalog read grant", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ws-catalog-grant-"));
  const workspace = createWorkspace({
    stateFile: path.join(dir, "workspaces.json"),
    available: new Set(),
  });
  const kernel = makeKernel(workspace, () => {}, readHost({}, true), []);
  try {
    await assert.rejects(kernel.start(), /marketplace.catalog/);
  } finally {
    await kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function injectedWorkspaceFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ws-storage-"));
  const stateFile = path.join(dir, "workspaces.json");
  const state: WorkspaceDiskState = { lastWorkspaceId: null, workspaces: [] };
  let reads = 0;
  let writes = 0;
  let dispose: (() => void | Promise<void>) | undefined;
  const store: WorkspaceStateStore = {
    read: () => {
      reads++;
      return state;
    },
    transact: (_file, change) => {
      writes++;
      return change(state);
    },
  };
  const provider: Plugin = {
    manifest: { version: "0.1.0", id: "workspace-storage", requires: [], provides: [workspaceState] },
    setup(ctx) {
      dispose = ctx.provide(workspaceState, store);
    },
  };
  const workspace = createWorkspace({ stateFile, available: new Set(["dev-workspace"]) });
  const kernel = makeKernel(workspace, () => {}, readHost({}, true), [marketplaceCatalog], provider);
  return { dir, stateFile, workspace, kernel, dispose: () => dispose, reads: () => reads, writes: () => writes };
}

void test("workspace resolves workspace.state from the kernel provider and fails closed after revocation", async () => {
  const fixture = injectedWorkspaceFixture();
  const { dir, stateFile, workspace, kernel } = fixture;
  try {
    await kernel.start();
    await kernel.use(operations, async (ops) => {
      await workspaceCreate.call(ops, { name: "Injected" });
      assert.equal(fixture.writes(), 1);
      assert.equal(fixture.reads(), 0);
      assert.equal(workspace.lastWorkspaceId(), "injected");
      assert.equal(fixture.reads(), 1);
      assert.equal(fs.existsSync(stateFile), false);
      const dispose = fixture.dispose();
      assert.ok(dispose);
      await dispose();
      assert.equal(kernel.plugins().find(({ id }) => id === "workspace")?.state, "pending");
      assert.throws(() => workspace.lastWorkspaceId(), /Workspace state storage unavailable/);
      assert.throws(() => workspace.enabledPlugins("injected"), /Workspace state storage unavailable/);
    });
  } finally {
    await kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("workspace state lookup fails closed after kernel.stop()", async () => {
  const fixture = injectedWorkspaceFixture();
  const { dir, workspace, kernel } = fixture;
  try {
    await kernel.start();
    await kernel.use(operations, async (ops) => {
      await workspaceCreate.call(ops, { name: "Stopped" });
    });
    await kernel.stop();
    assert.throws(() => workspace.lastWorkspaceId(), /Workspace state storage unavailable/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("workspace state storage writes compatible JSON and locks concurrent access", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ws-state-"));
  const file = path.join(dir, "workspaces.json");
  try {
    const { storage } = createWorkspaceStorage();
    assert.deepEqual(storage.read(file), { lastWorkspaceId: null, workspaces: [] });
    const created = storage.transact(file, (state) => {
      const record = { id: "alpha", name: "Alpha", plugins: [], createdAt: "t", updatedAt: "t" };
      state.workspaces.push(record);
      state.lastWorkspaceId = record.id;
      return record.id;
    });
    assert.equal(created, "alpha");
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {
      lastWorkspaceId: "alpha",
      workspaces: [{ id: "alpha", name: "Alpha", plugins: [], createdAt: "t", updatedAt: "t" }],
    });
    fs.mkdirSync(`${file}.lock`);
    fs.writeFileSync(path.join(`${file}.lock`, "owner.json"), JSON.stringify({ pid: 999999, createdAt: 0 }));
    assert.equal(
      storage.transact(file, (state) => {
        state.lastWorkspaceId = null;
        return true;
      }),
      true,
    );
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { lastWorkspaceId: string | null };
    assert.equal(parsed.lastWorkspaceId, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
