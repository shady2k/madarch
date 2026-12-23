import { marketplaceCatalog } from "../packages/contracts/marketplace/src/index.ts";
import { createMarketplace } from "../plugins/platform/marketplace/src/index.ts";
import { createNetwork } from "../plugins/platform/network/src/index.ts";
import "./dom.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { installLocalization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import { operations, type OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { buildRootContext } from "../plugins/interface/web/src/workspace-node-hooks.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createWorkspace, workspaceOperations } from "../plugins/platform/workspace/src/index.ts";
import { createWorkspaceStorage } from "../plugins/storage/workspace/src/index.ts";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import SkeletonPlugin from "../plugins/ui/skeleton/src/browser.tsx";
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import TextareaPlugin from "../plugins/ui/textarea/src/browser.tsx";
import SettingsView from "../plugins/view/settings/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = __modules["react-dom/client"] as {
  readonly createRoot: (el: Element) => { render(node: unknown): void; unmount(): void };
};
type Call = { op: string; input: unknown };
const op = (name: string, owner: string): OperationDescriptor => ({ name, owner, description: name });
const OPS: readonly OperationDescriptor[] = [
  op("workspace.current", "workspace"),
  op("workspace.update-settings", "workspace"),
  op("template.state", "product-management"),
  op("marketplace.list", "marketplace"),
];
const WIDGETS = Object.entries({
  "ui.badge": BadgePlugin,
  "ui.button": ButtonPlugin,
  "ui.disclosure": DisclosurePlugin,
  "ui.field-label": FormPlugin,
  "ui.form": FormPlugin,
  "ui.input": InputPlugin,
  "ui.page-header": PageHeaderPlugin,
  "ui.skeleton": SkeletonPlugin,
  "ui.tabs": TabsPlugin,
  "ui.textarea": TextareaPlugin,
  "view.settings": SettingsView,
});
const REPLIES: Readonly<Record<string, unknown>> = {
  "template.state": { applied: false, state: null, preset: { id: "product-management", title: "Product management" } },
  "marketplace.list": { plugins: [{ id: "system.entity.adr", title: "ADRs", category: "entity" }], sources: [] },
};
const assertCleanI18n = (s: string) => {
  assert.doesNotMatch(
    s,
    /\b(all-areas|open-glossary|about-type|tab-personal|tab-admin|catalog-add-soon|loading-relations)\b/,
  );
  assert.doesNotMatch(s, /\{\{[^}]+\}\}/);
};
function makeI18n(lang: "ru" | "en"): Localization {
  return {
    language: () => lang,
    languages: () => ["ru", "en"],
    select: () => undefined,
    subscribe: () => () => undefined,
    translate: (_ns, dicts, key, vals) =>
      (dicts[lang]?.[key] ?? dicts.en?.[key] ?? key).replace(/{{\s*([\w-]+)\s*}}/g, (m, k: string) =>
        vals && Object.hasOwn(vals, k) ? String(vals[k]) : m,
      ),
  };
}

async function mountSettings(invoke: (name: string, input: unknown) => Promise<unknown>) {
  installLocalization(makeI18n("ru"));
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  const slots = loadSlots(
    WIDGETS.map(([componentId, render], i) => ({ ...react, url: `/c${String(i)}.js`, componentId, render })),
  );
  const extra = { route: ["settings"], pages: [], reload: () => undefined };
  const ctx = buildRootContext(
    slots,
    "view.settings",
    { operations: OPS, signal: new AbortController().signal },
    invoke,
    extra,
  );
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await SharedReact.act(async () => {
    root.render(
      SharedReact.createElement(
        UiRuntimeContext.Provider,
        { value: ctx },
        SharedReact.createElement(slots.component("view.settings"), { context: ctx }),
      ),
    );
    await new Promise((r) => setTimeout(r, 15));
  });
  const stop = async () => {
    await SharedReact.act(() => {
      root.unmount();
    });
    host.remove();
    installLocalization(undefined);
  };
  return { host, text: () => host.textContent, stop };
}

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
  const storage = createWorkspaceStorage();
  const workspace = createWorkspace({
    stateFile,
    available: new Set(["graph"]),
    onActiveChange: (ws) => {
      host.setWorkspace(ws.id);
    },
  });
  const kernel = createKernel({
    plugins: [
      createNetwork(),
      createMarketplace({ pluginsRoot: "", builtin: { templates: [], plugins: [] } }).plugin,
      storage.plugin,
      workspace.plugin,
      createOperations({
        host,
        providers: [{ token: workspaceOperations, owner: "workspace", prefix: "workspace" }],
        providerAvailability: () => () => true,
      }),
    ],
    grants: {
      network: { provide: ["network"] },
      marketplace: { read: ["network"], provide: ["operations.provider.marketplace", marketplaceCatalog.name] },
      "workspace-storage": { provide: ["workspace.state"] },
      workspace: { read: [marketplaceCatalog.name, "workspace.state"], provide: [workspaceOperations.name] },
      operations: { read: [workspaceOperations.name], provide: ["operations"] },
    },
  });
  await kernel.start();
  return { kernel, invoke: (name: string, input: unknown) => kernel.use(operations, (api) => api.invoke(name, input)) };
}

type WsEnv = Awaited<ReturnType<typeof bootWorkspace>>;
const makeWsInvoke =
  (env: WsEnv, calls?: Call[]) =>
  (name: string, input: unknown): Promise<unknown> => {
    calls?.push({ op: name, input });
    return name === "workspace.current" || name === "workspace.update-settings"
      ? env.invoke(name, input)
      : Promise.resolve(REPLIES[name] ?? {});
  };

async function saveRussianLanguage(env: WsEnv): Promise<void> {
  const calls: Call[] = [];
  location.hash = "#settings?tab=admin";
  const admin = await mountSettings(makeWsInvoke(env, calls));
  try {
    assert.ok(admin.text().includes("madarch") && admin.text().includes("ADRs") && admin.text().includes("Выключен"));
    const input = admin.host.querySelector("input[placeholder]");
    assert.ok(input instanceof HTMLInputElement);
    assert.equal(input.value, "en");
    assertCleanI18n(admin.text());
    await SharedReact.act(() => {
      input.value = "ru";
    });
    await SharedReact.act(async () => {
      input.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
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
    const fresh = await mountSettings(makeWsInvoke(second));
    try {
      assert.equal(fresh.host.querySelector<HTMLInputElement>("input[placeholder]")?.value, "ru");
    } finally {
      await fresh.stop();
    }
  } finally {
    await second.kernel.stop();
  }
}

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
