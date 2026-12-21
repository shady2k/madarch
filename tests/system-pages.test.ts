import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createWorkspace, workspaceOperations } from "../plugins/platform/workspace/src/index.ts";
import { assertCleanI18n, mountSystemPage, REPLIES, type Call } from "./system-pages.fixture.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

const emptyCatalog = {
  catalog: () => Promise.resolve({ templates: [], plugins: [] }),
  builtin: () => ({ templates: [] }),
};
const findBtn = (root: Element, label: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent === label);

function makeHost(workspaceId = "") {
  const signal = new AbortController().signal;
  let active = workspaceId;
  const listeners = new Set<(c?: { workspaceId?: string }) => void>();
  return {
    current: () =>
      Object.freeze({
        principal: Object.freeze({ id: "owner" }),
        workspaceId: active,
        revision: "1",
        permissions: Object.freeze(["workspace.read", "workspace.write"]),
        opaque: undefined,
        signal,
      }),
    subscribe: (fn: (c?: { workspaceId?: string }) => void) => (listeners.add(fn), () => void listeners.delete(fn)),
    setWorkspace: (next: string) => {
      if (next === active) return;
      const prev = active;
      active = next;
      for (const listener of listeners) listener({ workspaceId: prev });
    },
  };
}

async function bootWorkspace(stateFile: string, workspaceId = "") {
  const host = makeHost(workspaceId);
  const workspace = createWorkspace({
    stateFile,
    catalog: emptyCatalog,
    available: new Set(["graph"]),
    onActiveChange: (ws) => {
      host.setWorkspace(ws.id);
    },
  });
  const kernel = createKernel({
    plugins: [
      workspace.plugin,
      createOperations({
        host,
        providers: [{ token: workspaceOperations, owner: "workspace", prefix: "workspace" }],
        providerAvailability: () => () => true,
      }),
    ],
    grants: {
      workspace: { read: [], provide: [workspaceOperations.name] },
      operations: { read: [workspaceOperations.name], provide: ["operations"] },
    },
  });
  await kernel.start();
  return { kernel, invoke: (name: string, input: unknown) => kernel.use(operations, (api) => api.invoke(name, input)) };
}

type WsEnv = Awaited<ReturnType<typeof bootWorkspace>>;
const makeWsInvoke =
  (env: WsEnv) =>
  (name: string, input: unknown): Promise<unknown> =>
    name === "workspace.current" || name === "workspace.update-settings"
      ? env.invoke(name, input)
      : Promise.resolve(REPLIES[name] ?? {});

async function saveRussianLanguage(env: WsEnv): Promise<void> {
  const calls: Call[] = [];
  location.hash = "#settings?tab=admin";
  const admin = await mountSystemPage("view.settings", ["settings"], "ru", { calls, invoke: makeWsInvoke(env) });
  try {
    assert.ok(admin.text().includes("madarch") && admin.text().includes("ADRs") && admin.text().includes("Выключен"));
    assert.equal(findBtn(admin.host, "English")?.getAttribute("aria-pressed"), "true");
    assertCleanI18n(admin.text());
    await SharedReact.act(() => {
      findBtn(admin.host, "Русский")?.click();
    });
    await SharedReact.act(async () => {
      findBtn(admin.host, "Сохранить")?.click();
      await new Promise((r) => setTimeout(r, 15));
    });
    assert.ok(calls.some((c) => c.op === "workspace.update-settings"));
  } finally {
    await admin.stop();
  }
}

async function verifyPersistedRussian(stateFile: string): Promise<void> {
  const second = await bootWorkspace(stateFile, "madarch");
  try {
    const reloaded = (await second.invoke("workspace.current", {})) as { workspace: { contentLanguage: string } };
    assert.equal(reloaded.workspace.contentLanguage, "ru");
    const fresh = await mountSystemPage("view.settings", ["settings"], "ru", { invoke: makeWsInvoke(second) });
    try {
      assert.equal(findBtn(fresh.host, "Русский")?.getAttribute("aria-pressed"), "true");
      assert.equal(findBtn(fresh.host, "English")?.getAttribute("aria-pressed"), "false");
    } finally {
      await fresh.stop();
    }
  } finally {
    await second.kernel.stop();
  }
}

void test("catalog and glossary render live data in RU and EN", async () => {
  for (const [id, route, lang, expectText] of [
    ["view.catalog", ["catalog"], "ru", "Каталог сущностей"],
    ["view.catalog", ["catalog"], "en", "Entity catalog"],
    ["view.glossary", ["glossary"], "ru", "Активен"],
    ["view.glossary", ["glossary"], "en", "Active"],
  ] as const) {
    const view = await mountSystemPage(id, route, lang);
    try {
      assert.ok(view.text().includes(expectText));
      assertCleanI18n(view.text());
    } finally {
      await view.stop();
    }
  }
});

void test("settings persists contentLanguage via real workspace store and reloads saved value", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-system-pages-"));
  const stateFile = path.join(dir, "workspaces.json");
  try {
    const first = await bootWorkspace(stateFile);
    try {
      await first.invoke("workspace.create", { id: "madarch", name: "madarch", contentLanguage: "en" });
      await saveRussianLanguage(first);
    } finally {
      await first.kernel.stop();
    }
    await verifyPersistedRussian(stateFile);
  } finally {
    location.hash = "";
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

void test("sidebar links catalog, glossary, and settings without automations", async () => {
  const nav = await mountSystemPage("nav.sidebar", ["catalog"], "ru");
  try {
    const hrefs = [...nav.host.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    assert.ok(hrefs.includes("#catalog") && hrefs.includes("#glossary") && hrefs.includes("#settings"));
    assert.equal(hrefs.includes("#automations"), false);
  } finally {
    await nav.stop();
  }
});
