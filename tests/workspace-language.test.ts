import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createWorkspace, workspaceOperations } from "../plugins/platform/workspace/src/index.ts";

const makeTempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

const emptyCatalog = {
  catalog: () => Promise.resolve({ templates: [], plugins: [] }),
  builtin: () => ({ templates: [] }),
};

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
    setWorkspace: (next: string) => {
      if (next === active) return;
      const prev = active;
      active = next;
      for (const listener of listeners) listener({ workspaceId: prev });
    },
  };
}

async function bootWorkspace(dir: string, permissions: string[], workspaceId = "") {
  const host = makeWorkspaceHost(permissions, workspaceId);
  const workspace = createWorkspace({
    stateFile: path.join(dir, "workspaces.json"),
    catalog: emptyCatalog,
    available: new Set(["graph"]),
    onActiveChange: (ws) => {
      host.setWorkspace(ws.id);
    },
  });
  const kernel = createKernel({
    plugins: [
      workspace.plugin,
      createOperations({ host, providers: [{ token: workspaceOperations, owner: "workspace", prefix: "workspace" }] }),
    ],
    grants: {
      workspace: { read: [], provide: [workspaceOperations.name] },
      operations: { read: [workspaceOperations.name], provide: ["operations"] },
    },
  });
  await kernel.start();
  const call = <T>(name: string, input: unknown) =>
    kernel.use(operations, (api) => api.invoke(name, input)) as Promise<T>;
  return { kernel, call };
}

type WsEnv = Awaited<ReturnType<typeof bootWorkspace>>;

async function verifyCreateAndValidation(env: WsEnv): Promise<void> {
  assert.ok(!(await env.kernel.use(operations, (api) => api.list())).includes("workspace.update-settings"));
  const created = await env.call<{ value: { id: string; contentLanguage: string } }>("workspace.create", {
    id: "madarch",
    name: "madarch",
  });
  assert.equal(created.value.contentLanguage, "en");
  const localized = await env.call<{ value: { id: string; contentLanguage: string } }>("workspace.create", {
    id: "docs-ru",
    name: "Docs RU",
    contentLanguage: "ru-ru",
  });
  assert.equal(localized.value.contentLanguage, "ru-RU");
  await assert.rejects(() => env.call("workspace.create", { name: "Bad", contentLanguage: "en_US" }));
  await assert.rejects(() => env.call("workspace.update-settings", { contentLanguage: "bad tag" }));
  await assert.rejects(() => env.call("workspace.update-settings", { contentLanguage: "en", extra: true }));
  await env.call("workspace.open", { workspaceId: "madarch" });
  await env.call("workspace.update-settings", { contentLanguage: "en-us" });
  const current = await env.call<{ workspace: { contentLanguage: string } }>("workspace.current", {});
  assert.equal(current.workspace.contentLanguage, "en-US");
}

void test("workspace contentLanguage defaults to en, validates BCP 47, and persists across reloads", async () => {
  const dir = makeTempDir("madarch-lang-");
  const env = await bootWorkspace(dir, ["workspace.read", "workspace.write"]);
  try {
    await verifyCreateAndValidation(env);
  } finally {
    await env.kernel.stop();
  }
  const reopened = await bootWorkspace(dir, ["workspace.read", "workspace.write"], "madarch");
  try {
    const current = await reopened.call<{ workspace: { contentLanguage: string } }>("workspace.current", {});
    assert.equal(current.workspace.contentLanguage, "en-US");
    await reopened.call("workspace.update-settings", { contentLanguage: "en" });
    await reopened.call("workspace.open", { workspaceId: "docs-ru" });
    await reopened.call("workspace.open", { workspaceId: "madarch" });
    const after = await reopened.call<{ workspace: { contentLanguage: string } }>("workspace.current", {});
    assert.equal(after.workspace.contentLanguage, "en");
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
    const before = await env.call<{ workspace: { contentLanguage: string } }>("workspace.current", {});
    assert.equal(before.workspace.contentLanguage, "en");
    await env.call("workspace.update-plugins", { disable: ["graph"] });
    const after = await env.call<{ workspace: { contentLanguage: string; plugins: string[] } }>(
      "workspace.current",
      {},
    );
    assert.equal(after.workspace.contentLanguage, "en");
    assert.deepEqual(after.workspace.plugins, []);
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
    assert.ok(!(await env.kernel.use(operations, (api) => api.list())).includes("workspace.update-settings"));
    await assert.rejects(() => env.call("workspace.update-settings", { contentLanguage: "ru" }), /Operation not found/);
  } finally {
    await env.kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
