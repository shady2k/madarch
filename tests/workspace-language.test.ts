import { z } from "zod";
import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation, type EntityCall } from "../test-support/entity-test-operations.ts";
import { workspaceState } from "../packages/contracts/workspace-state/src/index.ts";
import { network } from "../packages/contracts/network/src/index.ts";
import { marketplaceCatalog } from "../packages/contracts/marketplace/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createMarketplace, marketplaceOperations } from "../plugins/platform/marketplace/src/index.ts";
import { createMarketplaceStorage } from "../plugins/storage/marketplace/src/index.ts";
import { createNetwork } from "../plugins/platform/network/src/index.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createWorkspace, workspaceOperations } from "../plugins/platform/workspace/src/index.ts";
import { createWorkspaceStorage } from "../plugins/storage/workspace/src/index.ts";

const workspaceReply = z.object({
  id: z.string(),
  contentLanguage: z.string(),
  plugins: z.array(z.string()),
  translationLanguages: z.array(z.string()).optional(),
  idPrefixes: z.record(z.string(), z.string()).optional(),
});
const navigation = z.object({
  pages: z.array(z.string()),
  views: z.array(z.object({ operation: z.string(), view: z.string() })),
});
const navigationWriteReply = z.object({ outcome: z.string(), value: navigation });
const workspaceOps = {
  create: defineEntityTestOperation("workspace.create", z.object({ value: workspaceReply })),
  current: defineEntityTestOperation("workspace.current", z.object({ workspace: workspaceReply })),
  open: defineEntityTestOperation("workspace.open", graphRow),
  updateSettings: defineEntityTestOperation("workspace.update-settings", graphRow),
  updatePlugins: defineEntityTestOperation("workspace.update-plugins", graphRow),
  navigation: defineEntityTestOperation("workspace.navigation", z.object({ navigation: navigation.nullable() })),
  updateNavigation: defineEntityTestOperation(
    "workspace.update-navigation",
    // Retain the runtime object so the test can check its original frozen state.
    z.custom<z.infer<typeof navigationWriteReply>>((raw) => navigationWriteReply.safeParse(raw).success),
  ),
};

const makeTempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const mf = { name: "marketplace.files", version: "1.0.0" };

function makeWorkspaceHost(permissions: string[], workspaceId = "") {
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
    setWorkspace: (ws: { id: string }) => {
      if (ws.id === active) return;
      const prev = active;
      active = ws.id;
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
async function bootWorkspace(dir: string, permissions: string[], workspaceId = "") {
  const host = makeWorkspaceHost(permissions, workspaceId);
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
  const call: EntityCall = (operation, input) => kernel.use(operations, (api) => operation.call(api, input));
  return { kernel, call, workspace };
}

type WsEnv = Awaited<ReturnType<typeof bootWorkspace>>;

async function verifyTagsAndValidation(env: WsEnv): Promise<void> {
  assert.ok(!(await env.kernel.use(operations, (api) => api.list())).includes(workspaceOps.updateSettings.name));
  const created = await env.call(workspaceOps.create, {
    id: "madarch",
    name: "madarch",
  });
  assert.equal(created.value.contentLanguage, "en");
  const cases = [
    ["docs-ru", "ru-ru", "ru-RU"],
    ["docs-sr", "sr-latn-rs", "sr-Latn-RS"],
    ["docs-priv", "X-Team-01", "x-team-01"],
    ["docs-gf", "en-gb-oed", "en-GB-oed"],
    ["docs-ext", "en-us-x-internal", "en-US-x-internal"],
  ] as const;
  for (const [id, raw, expected] of cases) {
    const res = await env.call(workspaceOps.create, {
      id,
      name: id,
      contentLanguage: raw,
    });
    assert.equal(res.value.contentLanguage, expected);
  }
  for (const tag of ["en_US", "bad tag", "x-", "en-u-a-b", "en-a-bbb-a-ccc", "sl-rozaj-rozaj"]) {
    await assert.rejects(() => env.call(workspaceOps.create, { name: "Bad", contentLanguage: tag }));
  }
  await assert.rejects(() => env.call(workspaceOps.updateSettings, { contentLanguage: "en", extra: true }));
  await env.call(workspaceOps.open, { workspaceId: "madarch" });
  await env.call(workspaceOps.updateSettings, { contentLanguage: "en-us" });
  const current = await env.call(workspaceOps.current, {});
  assert.equal(current.workspace.contentLanguage, "en-US");
}

void test("workspace contentLanguage validates RFC 5646 BCP 47 tags and persists across reloads", async () => {
  const dir = makeTempDir("madarch-lang-");
  const env = await bootWorkspace(dir, ["workspace.read", "workspace.write"]);
  try {
    await verifyTagsAndValidation(env);
  } finally {
    await env.kernel.stop();
  }
  const reopened = await bootWorkspace(dir, ["workspace.read", "workspace.write"], "madarch");
  try {
    const cur = () => reopened.call(workspaceOps.current, {});
    assert.equal((await cur()).workspace.contentLanguage, "en-US");
    await reopened.call(workspaceOps.updateSettings, { contentLanguage: "x-team" });
    await reopened.call(workspaceOps.open, { workspaceId: "docs-ru" });
    await reopened.call(workspaceOps.open, { workspaceId: "madarch" });
    assert.equal((await cur()).workspace.contentLanguage, "x-team");
  } finally {
    await reopened.kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("legacy workspaces default contentLanguage to en and preserve it on plugin updates", async () => {
  const dir = makeTempDir("madarch-legacy-lang-");
  fs.writeFileSync(
    path.join(dir, "workspaces.json"),
    JSON.stringify({
      lastWorkspaceId: "madarch",
      workspaces: [{ id: "madarch", name: "madarch", plugins: ["graph"], createdAt: "t1", updatedAt: "t1" }],
    }),
  );
  const env = await bootWorkspace(dir, ["workspace.read", "workspace.write"], "madarch");
  try {
    const cur = await env.call(workspaceOps.current, {});
    assert.equal(cur.workspace.contentLanguage, "en");
    await env.call(workspaceOps.updatePlugins, { disable: ["graph"] });
    const after = await env.call(workspaceOps.current, {});
    assert.deepEqual([after.workspace.contentLanguage, after.workspace.plugins], ["en", []]);
  } finally {
    await env.kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("translation languages are canonical, distinct, persisted, and exclude the source", async () => {
  const dir = makeTempDir("madarch-translations-");
  const env = await bootWorkspace(dir, ["workspace.read", "workspace.write"]);
  const read = async () => (await env.call(workspaceOps.current, {})).workspace.translationLanguages;
  try {
    await env.call(workspaceOps.create, { name: "Example" });
    assert.deepEqual(await read(), []);
    await env.call(workspaceOps.updateSettings, { translationLanguages: [" RU ", "ru", "EN", "pt-br", "iw", "he"] });
    assert.deepEqual(await read(), ["ru", "pt-BR", "he"]);
    await assert.rejects(() => env.call(workspaceOps.updateSettings, { translationLanguages: ["bad tag"] }));
    await assert.rejects(() => env.call(workspaceOps.updateSettings, { translationLanguages: null }));
    await env.call(workspaceOps.updateSettings, { contentLanguage: "ru" });
    assert.deepEqual(await read(), ["pt-BR", "he"]);
    await env.call(workspaceOps.updateSettings, { translationLanguages: [] });
    assert.deepEqual(await read(), []);
  } finally {
    await env.kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("workspace idPrefixes validates, persists, and can be cleared", async () => {
  const dir = makeTempDir("madarch-id-prefixes-"),
    env = await bootWorkspace(dir, ["workspace.read", "workspace.write"]);
  try {
    await env.call(workspaceOps.create, { name: "Example" });
    await env.call(workspaceOps.updateSettings, { idPrefixes: { requirement: "NEED", adr: "DEC" } });
    const read = async () => (await env.call(workspaceOps.current, {})).workspace.idPrefixes;
    assert.deepEqual(await read(), { requirement: "NEED", adr: "DEC" });
    for (const idPrefixes of [
      { Requirement: "NEED" },
      { requirement: "need" },
      { requirement: "NEED-" },
      { requirement: 1 },
    ]) {
      await assert.rejects(() => env.call(workspaceOps.updateSettings, { idPrefixes }));
    }
    await assert.rejects(() => env.call(workspaceOps.create, { name: "Bad", idPrefixes: { adr: "bad" } }));
    await env.call(workspaceOps.updateSettings, { idPrefixes: {} });
    assert.deepEqual(await read(), {});
  } finally {
    await env.kernel.stop();
  }
  const state = JSON.parse(fs.readFileSync(path.join(dir, "workspaces.json"), "utf8")) as {
    lastWorkspaceId: string;
  };
  const reopened = await bootWorkspace(dir, ["workspace.read", "workspace.write"], state.lastWorkspaceId);
  try {
    const current = await reopened.call(workspaceOps.current, {});
    assert.deepEqual(current.workspace.idPrefixes, {});
  } finally {
    await reopened.kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("workspace creation validates and stores translation languages with the content language", async () => {
  const dir = makeTempDir("madarch-create-languages-");
  const env = await bootWorkspace(dir, ["workspace.read", "workspace.write"]);
  try {
    for (const translationLanguages of [null, ["bad tag"], [42]]) {
      await assert.rejects(() => env.call(workspaceOps.create, { name: "Invalid", translationLanguages }));
    }
    await env.call(workspaceOps.create, {
      name: "Example",
      contentLanguage: "ru",
      translationLanguages: [" RU ", "EN", "en", "pt-br"],
    });
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "workspaces.json"), "utf8")) as {
      workspaces: { contentLanguage: string; translationLanguages: string[] }[];
    };
    assert.equal(saved.workspaces.length, 1);
    const [workspace] = saved.workspaces;
    assert.ok(workspace);
    assert.equal(workspace.contentLanguage, "ru");
    assert.deepEqual(workspace.translationLanguages, ["en", "pt-BR"]);
  } finally {
    await env.kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("workspace.update-settings requires workspace.write permission", async () => {
  const dir = makeTempDir("madarch-lang-perm-");
  fs.writeFileSync(
    path.join(dir, "workspaces.json"),
    JSON.stringify({
      lastWorkspaceId: "madarch",
      workspaces: [
        { id: "madarch", name: "madarch", contentLanguage: "en", plugins: [], createdAt: "t1", updatedAt: "t1" },
      ],
    }),
  );
  const env = await bootWorkspace(dir, ["workspace.read"], "madarch");
  try {
    const list = await env.kernel.use(operations, (api) => api.list());
    assert.ok(!list.includes(workspaceOps.updateSettings.name));
    assert.ok(!list.includes(workspaceOps.updateNavigation.name));
    await assert.rejects(() => env.call(workspaceOps.updateSettings, { contentLanguage: "ru" }), /Operation not found/);
    await assert.rejects(
      () => env.call(workspaceOps.updateNavigation, { pages: [], views: [] }),
      /Operation not found/,
    );
    const result = await env.call(workspaceOps.navigation, {});
    assert.equal(result.navigation, null);
  } finally {
    await env.kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("workspace.update-navigation returns the stored frozen snapshot", async () => {
  const dir = makeTempDir("madarch-nav-snapshot-");
  fs.writeFileSync(
    path.join(dir, "workspaces.json"),
    JSON.stringify({
      lastWorkspaceId: "madarch",
      workspaces: [
        { id: "madarch", name: "madarch", contentLanguage: "en", plugins: [], createdAt: "t1", updatedAt: "t1" },
      ],
    }),
  );
  const env = await bootWorkspace(dir, ["workspace.read", "workspace.write"], "madarch");
  try {
    const pages = ["catalog", "docs"];
    const views = [{ operation: "task.list", view: "board" }];
    const pending = env.call(workspaceOps.updateNavigation, { pages, views });
    pages.push("mutated-before-await");
    views.push({ operation: "task.list", view: "mutated-before-await" });
    const committed = await pending;
    assert.equal(committed.outcome, "committed");
    pages.push("mutated");
    views.push({ operation: "task.list", view: "mutated" });
    assert.deepEqual(committed.value.pages, ["catalog", "docs"]);
    assert.deepEqual(committed.value.views, [{ operation: "task.list", view: "board" }]);
    const read = await env.call(workspaceOps.navigation, {});
    assert.deepEqual(committed.value, read.navigation);
    assert.equal(Object.isFrozen(committed.value), true);
  } finally {
    await env.kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
