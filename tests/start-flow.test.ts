import { migrateWorkspace } from "../apps/madarch/src/workspace-migration.ts";
import { startOperations as start } from "../test-support/start-flow-operations.ts";
import { createWorkspaceStore } from "../plugins/platform/workspace/src/store.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createWorkspace, workspaceOperations } from "../plugins/platform/workspace/src/index.ts";
import { marketplaceFiles } from "../packages/contracts/marketplace-files/src/index.ts";
import { marketplaceCatalog } from "../packages/contracts/marketplace/src/index.ts";
import { workspaceState } from "../packages/contracts/workspace-state/src/index.ts";
import { createWorkspaceStorage } from "../plugins/storage/workspace/src/index.ts";
import { createMarketplace, marketplaceOperations } from "../plugins/platform/marketplace/src/index.ts";
import { createMarketplaceStorage } from "../plugins/storage/marketplace/src/index.ts";
import { createNetwork } from "../plugins/platform/network/src/index.ts";

const START_PROVIDERS = [
  { token: workspaceOperations, owner: "workspace", prefix: "workspace" },
  { token: marketplaceOperations, owner: "marketplace", prefix: "marketplace" },
];

const makeTempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

type Change = { workspaceId?: string; principalId?: string };
function makeHost(permissions: string[], workspaceId = "") {
  const signal = new AbortController().signal;
  let state = { principalId: "alice", workspaceId, revision: "1", permissions };
  const ls = new Set<(c?: Change) => void>();
  return {
    current: () =>
      Object.freeze({
        principal: Object.freeze({ id: state.principalId }),
        workspaceId: state.workspaceId,
        revision: state.revision,
        permissions: Object.freeze([...state.permissions]),
        opaque: undefined,
        signal,
      }),
    subscribe: (l: (c?: Change) => void) => (
      ls.add(l),
      () => {
        ls.delete(l);
      }
    ),
    setWorkspace: (next: string) => {
      const prev = state.workspaceId;
      state = { ...state, workspaceId: next };
      for (const l of ls) l({ workspaceId: prev });
    },
    setPrincipal: (next: string) => {
      state = { ...state, principalId: next };
      for (const l of ls) l();
    },
  };
}

const START_AVAILABLE = new Set([
  "graph",
  "source.git",
  "source.worktree",
  "statement",
  "quote",
  "block",
  "product",
  "milestone",
  "task",
  "defect",
  "person",
  "adr",
  "diagram",
  "component",
  "service",
  "tracker",
  "data-collection",
  "data-query",
  "saved-view",
]);

function makeStartKernel(dir: string, pluginsRoot: string, host: ReturnType<typeof makeHost>) {
  const stateFile = path.join(dir, "workspaces.json");
  const storage = createWorkspaceStorage();
  const store = createWorkspaceStore(storage.storage, stateFile);
  const marketplaceStorage = createMarketplaceStorage();
  const marketplace = createMarketplace({
    pluginsRoot,
    sourcesFile: path.join(dir, "sources.json"),
  });
  const workspace = createWorkspace({
    stateFile,
    available: START_AVAILABLE,
    onActiveChange: (ws) => {
      host.setWorkspace(ws.id);
    },
  });
  const kernel = createKernel({
    plugins: [
      createNetwork(),
      storage.plugin,
      marketplaceStorage.plugin,
      workspace.plugin,
      marketplace.plugin,
      createOperations({ host, providers: START_PROVIDERS, validator: createContractValidator() }),
    ],
    grants: {
      network: { read: [], provide: [{ name: "network", version: "1.0.0" }] },
      "workspace-storage": { read: [], provide: [workspaceState] },
      "marketplace-storage": { read: [], provide: [marketplaceFiles] },
      workspace: { read: [marketplaceCatalog, workspaceState], provide: [workspaceOperations] },
      marketplace: {
        read: [{ name: "network", version: "1.0.0" }, marketplaceFiles],
        provide: [marketplaceOperations, marketplaceCatalog],
      },
      operations: { read: [workspaceOperations, marketplaceOperations], provide: [operations] },
    },
  });
  return { kernel, store };
}

void test("operations separates app-scope from workspace-scope and keeps workspace fail-closed", async () => {
  const dir = makeTempDir("madarch-ws-");
  const host = makeHost(["workspace.read", "workspace.write", "marketplace.read", "marketplace.write"]);
  const { kernel } = makeStartKernel(dir, path.resolve("plugins"), host);
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      const before = ops.list();
      assert.ok(before.includes(start.create.name) && before.includes(start.open.name));
      assert.ok(before.includes(start.list.name) && before.includes(start.catalog.name));
      assert.ok(!before.includes(start.plugins.name) && !before.includes(start.enable.name));
      await assert.rejects(start.plugins.call(ops, { enable: ["task"] }), /Operation not found/);
      await assert.rejects(start.enable.call(ops, { id: "task" }), /Operation not found/);
      const created = await start.create.call(ops, { name: "Alpha", template: "tracker" });
      assert.deepEqual({ o: created.outcome, id: created.value.id }, { o: "committed", id: "alpha" });
      assert.ok(ops.list().includes(start.plugins.name));
      assert.ok(Array.isArray((await start.list.call(ops, undefined)).workspaces));
      host.setPrincipal("");
      assert.deepEqual(ops.list(), []);
      await assert.rejects(start.list.call(ops, {}), /Operation not found/);
    });
  } finally {
    await kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("workspace plugin persists workspaces, switches, and remembers last workspace on disk", () => {
  const dir = makeTempDir("madarch-persist-");
  const file = path.join(dir, "workspaces.json");
  try {
    const storage = createWorkspaceStorage();
    const store1 = createWorkspaceStore(storage.storage, file);
    const first = store1.create({ name: "First Space", plugins: ["task"] });
    const second = store1.create({ name: "Second Space", template: "tracker" });
    assert.equal(store1.lastWorkspaceId(), second.id);
    store1.open(first.id);
    assert.equal(store1.lastWorkspaceId(), first.id);
    store1.updatePlugins(first.id, { enable: ["adr", "diagram"], disable: ["task"] });
    const store2 = createWorkspaceStore(storage.storage, file);
    assert.deepEqual(
      [store2.lastWorkspaceId(), store2.list().length, store2.get(first.id)?.plugins],
      [first.id, 2, ["adr", "diagram"]],
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("workspace store preserves custom selections and persists Tracker migration", () => {
  const dir = makeTempDir("madarch-tracker-migration-");
  const file = path.join(dir, "workspaces.json");
  try {
    const storage = createWorkspaceStorage().storage;
    const navigation = { pages: ["catalog"], views: [{ operation: "adr.list", view: "board" }] };
    const raw = createWorkspaceStore(storage, file).create({
      name: "Existing space",
      template: "dev-workspace",
      plugins: ["graph", "task", "dev-workspace", "adr"],
      navigation,
    });
    storage.transact(file, (state) => {
      state.workspaces = [{ ...raw, disabledPlugins: ["source.worktree", "diagram"] }];
    });
    const store = createWorkspaceStore(storage, file, undefined, migrateWorkspace);
    const migrated = store.get(raw.id);
    assert.ok(migrated);
    assert.equal(migrated.template, "tracker");
    assert.ok(migrated.plugins.includes("adr"));
    assert.ok(migrated.plugins.includes("product"));
    assert.ok(migrated.plugins.includes("defect"));
    assert.ok(!migrated.plugins.includes("source.worktree"));
    assert.deepEqual(migrated.disabledPlugins, ["source.worktree", "diagram"]);
    assert.deepEqual(migrated.navigation, navigation);
    store.open(raw.id);
    assert.deepEqual(createWorkspaceStore(storage, file).get(raw.id), migrated);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function writePoisonCatalog(dir: string) {
  const pluginsRoot = path.join(dir, "plugins");
  const poisonFile = path.join(dir, "poison-executed.txt");
  fs.mkdirSync(path.join(pluginsRoot, "preset", "starter"), { recursive: true });
  fs.mkdirSync(path.join(pluginsRoot, "entity", "poison", "src"), { recursive: true });
  fs.writeFileSync(
    path.join(pluginsRoot, "preset", "starter", "package.json"),
    JSON.stringify({
      name: "@madarch/plugin-starter",
      madarch: { id: "starter", title: "Starter", plugins: ["poison"] },
    }),
  );
  fs.writeFileSync(
    path.join(pluginsRoot, "entity", "poison", "package.json"),
    JSON.stringify({ name: "@madarch/plugin-poison", madarch: { id: "poison" } }),
  );
  fs.writeFileSync(
    path.join(pluginsRoot, "entity", "poison", "src", "index.ts"),
    `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(poisonFile)}, "ran"); throw new Error("NO");`,
  );
  const extIndex = path.join(dir, "external-index.json");
  fs.writeFileSync(
    extIndex,
    JSON.stringify({
      templates: [{ id: "ext-tpl", title: "External Template", plugins: ["ext-plugin"] }],
      plugins: [{ id: "ext-plugin", title: "External Plugin", description: "From JSON index" }],
    }),
  );
  return { pluginsRoot, poisonFile, extIndex };
}

void test("marketplace reads metadata without executing disabled plugin code and loads external JSON", async () => {
  const dir = makeTempDir("madarch-mp-");
  const { pluginsRoot, poisonFile, extIndex } = writePoisonCatalog(dir);
  const host = makeHost(["workspace.read", "workspace.write", "marketplace.read", "marketplace.write"]);
  const { kernel, store } = makeStartKernel(dir, pluginsRoot, host);
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      const cat = await start.catalog.call(ops, undefined);
      assert.deepEqual(
        cat.templates.map((t) => t.id),
        ["starter"],
      );
      assert.deepEqual(
        cat.plugins.map((p) => p.id),
        ["poison"],
      );
      assert.equal(fs.existsSync(poisonFile), false);
      await start.addSource.call(ops, { id: "community", url: extIndex, label: "Community" });
      assert.ok(JSON.stringify(await start.catalog.call(ops, { kind: null })).includes("ext-plugin"));
      const ws = store.create({ name: "Catalog Space" });
      host.setWorkspace(ws.id);
      await assert.rejects(start.plugins.call(ops, { template: "starter" }), /Operation failed/);
      await assert.rejects(start.plugins.call(ops, { enable: ["ext-plugin"] }), /Operation failed/);
      assert.deepEqual(store.get(ws.id)?.plugins, []);
      fs.writeFileSync(extIndex, JSON.stringify({ plugins: [{ id: "poison" }] }));
      await assert.rejects(start.catalog.call(ops, { kind: "templates" }), /Operation failed/);
      await assert.rejects(start.plugins.call(ops, { enable: ["poison"] }), /Operation failed/);
      assert.deepEqual(store.get(ws.id)?.plugins, []);
      assert.equal(fs.existsSync(poisonFile), false);
    });
  } finally {
    await kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("marketplace grants cannot change workspace settings", async () => {
  const dir = makeTempDir("madarch-grants-");
  const { pluginsRoot } = writePoisonCatalog(dir);
  const host = makeHost(["marketplace.read", "marketplace.write"], "private");
  const { kernel, store } = makeStartKernel(dir, pluginsRoot, host);
  store.create({ id: "private", name: "Private" });
  await kernel.start();
  try {
    await kernel.use(operations, async (ops) => {
      assert.ok(ops.list().includes(start.catalog.name));
      await assert.rejects(start.enable.call(ops, { id: "starter" }), /Operation not found/);
      await assert.rejects(start.plugins.call(ops, { template: "starter" }), /Operation not found/);
      assert.deepEqual(store.get("private")?.plugins, []);
    });
  } finally {
    await kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
