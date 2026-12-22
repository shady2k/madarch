import { createWorkspaceStore } from "../plugins/platform/workspace/src/store.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createWorkspace, workspaceOperations } from "../plugins/platform/workspace/src/index.ts";
import { marketplaceCatalog } from "../packages/contracts/marketplace/src/index.ts";
import { createMarketplace, marketplaceOperations } from "../plugins/platform/marketplace/src/index.ts";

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

function makeStartKernel(dir: string, pluginsRoot: string, host: ReturnType<typeof makeHost>) {
  const stateFile = path.join(dir, "workspaces.json");
  const store = createWorkspaceStore(stateFile);
  const marketplace = createMarketplace({ pluginsRoot, sourcesFile: path.join(dir, "sources.json") });
  const workspace = createWorkspace({
    stateFile,
    available: new Set(["graph", "task", "adr", "diagram", "component", "dev-workspace"]),
    onActiveChange: (ws) => {
      host.setWorkspace(ws.id);
    },
  });
  const kernel = createKernel({
    plugins: [
      workspace.plugin,
      marketplace.plugin,
      createOperations({
        host,
        providers: [
          { token: workspaceOperations, owner: "workspace", prefix: "workspace" },
          { token: marketplaceOperations, owner: "marketplace", prefix: "marketplace" },
        ],
      }),
    ],
    grants: {
      workspace: { read: [marketplaceCatalog.name], provide: [workspaceOperations.name] },
      marketplace: { read: [], provide: [marketplaceOperations.name, marketplaceCatalog.name] },
      operations: { read: [workspaceOperations.name, marketplaceOperations.name], provide: [operations.name] },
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
      assert.ok(before.includes("workspace.create") && before.includes("workspace.open"));
      assert.ok(before.includes("workspace.list") && before.includes("marketplace.list"));
      assert.ok(!before.includes("workspace.update-plugins") && !before.includes("marketplace.enable"));
      await assert.rejects(ops.invoke("workspace.update-plugins", { enable: ["task"] }), /Operation not found/);
      await assert.rejects(ops.invoke("marketplace.enable", { id: "task" }), /Operation not found/);
      const created = (await ops.invoke("workspace.create", { name: "Alpha", template: "dev-workspace" })) as {
        outcome: string;
        value: { id: string };
      };
      assert.deepEqual({ o: created.outcome, id: created.value.id }, { o: "committed", id: "alpha" });
      assert.ok(ops.list().includes("workspace.update-plugins"));
      host.setPrincipal("");
      assert.deepEqual(ops.list(), []);
      await assert.rejects(ops.invoke("workspace.list", {}), /Operation not found/);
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
    const store1 = createWorkspaceStore(file);
    const first = store1.create({ name: "First Space", plugins: ["task"] });
    const second = store1.create({ name: "Second Space", template: "dev-workspace" });
    assert.equal(store1.lastWorkspaceId(), second.id);
    store1.open(first.id);
    assert.equal(store1.lastWorkspaceId(), first.id);
    store1.updatePlugins(first.id, { enable: ["adr", "diagram"], disable: ["task"] });
    const store2 = createWorkspaceStore(file);
    assert.deepEqual(
      [store2.lastWorkspaceId(), store2.list().length, store2.get(first.id)?.plugins],
      [first.id, 2, ["adr", "diagram"]],
    );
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
      const cat = (await ops.invoke("marketplace.list", {})) as {
        templates: { id: string }[];
        plugins: { id: string }[];
      };
      assert.deepEqual(
        cat.templates.map((t) => t.id),
        ["starter"],
      );
      assert.deepEqual(
        cat.plugins.map((p) => p.id),
        ["poison"],
      );
      assert.equal(fs.existsSync(poisonFile), false);
      await ops.invoke("marketplace.add-source", { id: "community", url: extIndex, label: "Community" });
      assert.ok(JSON.stringify(await ops.invoke("marketplace.list", {})).includes("ext-plugin"));
      const ws = store.create({ name: "Catalog Space" });
      host.setWorkspace(ws.id);
      await assert.rejects(ops.invoke("workspace.update-plugins", { template: "starter" }), /Operation failed/);
      await assert.rejects(ops.invoke("workspace.update-plugins", { enable: ["ext-plugin"] }), /Operation failed/);
      assert.deepEqual(store.get(ws.id)?.plugins, []);
      fs.writeFileSync(extIndex, JSON.stringify({ plugins: [{ id: "poison" }] }));
      await assert.rejects(ops.invoke("marketplace.list", { kind: "templates" }), /Operation failed/);
      await assert.rejects(ops.invoke("workspace.update-plugins", { enable: ["poison"] }), /Operation failed/);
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
      assert.ok(ops.list().includes("marketplace.list"));
      await assert.rejects(ops.invoke("marketplace.enable", { id: "starter" }), /Operation not found/);
      await assert.rejects(ops.invoke("workspace.update-plugins", { template: "starter" }), /Operation not found/);
      assert.deepEqual(store.get("private")?.plugins, []);
    });
  } finally {
    await kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("workspace composition rejects a revoked marketplace catalog before persisting", async () => {
  const dir = makeTempDir("madarch-ws-no-catalog-");
  const host = makeHost(["workspace.write"]);
  const storeFile = path.join(dir, "workspaces.json");
  const workspace = createWorkspace({ stateFile: storeFile, available: new Set(["dev-workspace"]) });
  let revoke: (() => void | Promise<void>) | undefined;
  const kernel = createKernel({
    plugins: [
      {
        manifest: { id: "catalog", requires: [], provides: [marketplaceCatalog.name] },
        setup(ctx) {
          const builtin = () => ({
            templates: [{
              id: "dev-workspace", builtin: true, plugins: [], kind: "template" as const, source: "builtin",
              title: "Dev Workspace", description: "", category: "preset", packageName: "@madarch/plugin-dev-workspace",
            }],
            plugins: [],
          });
          revoke = ctx.provide(marketplaceCatalog, { builtin, catalog: () => Promise.resolve(builtin()) });
        },
      },
      workspace.plugin,
      createOperations({ host, providers: [{ token: workspaceOperations, owner: "workspace", prefix: "workspace" }] }),
    ],
    grants: {
      catalog: { provide: [marketplaceCatalog.name] },
      workspace: { read: [marketplaceCatalog.name], provide: [workspaceOperations.name] },
      operations: { read: [workspaceOperations.name], provide: [operations.name] },
    },
  });
  try {
    await kernel.start();
    await kernel.use(operations, (ops) => ops.invoke("workspace.create", { name: "Allowed", template: "dev-workspace" }));
    assert.ok(revoke);
    await revoke();
    await assert.rejects(
      kernel.use(operations, (ops) => ops.invoke("workspace.create", { name: "Denied", template: "dev-workspace" })),
      /Marketplace catalog unavailable/,
    );
    assert.deepEqual(createWorkspaceStore(storeFile).list().map((record) => record.id), ["allowed"]);
  } finally {
    await kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
