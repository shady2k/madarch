import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import PageLoadingPlugin from "../plugins/ui/page-loading/src/browser.tsx";
import { marketplaceCatalog } from "../packages/contracts/marketplace/src/index.ts";
import "./dom.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { installLocalization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import { defineOperation, operations, type OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { buildRootContext } from "../plugins/interface/web/src/workspace-node-hooks.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createWorkspace, workspaceOperations } from "../plugins/platform/workspace/src/index.ts";
import { createWorkspaceStorage } from "../plugins/storage/workspace/src/index.ts";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import TextareaPlugin from "../plugins/ui/textarea/src/browser.tsx";
import WorkspaceSettingsPlugin from "../plugins/ui/workspace-settings/src/browser.tsx";
import SettingsView from "../plugins/page/settings/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = __modules["react-dom/client"] as typeof import("react-dom/client");
type Call = { op: string; input: GraphRow };
const op = (name: string, owner: string): OperationDescriptor => ({ name, owner, description: name });
const current = defineOperation<GraphRow, GraphRow>("workspace.current", (raw) => graphRow.parse(raw));
const updateSettings = defineOperation<GraphRow, GraphRow>("workspace.update-settings", (raw) => graphRow.parse(raw));
const create = defineOperation<GraphRow, GraphRow>("workspace.create", (raw) => graphRow.parse(raw));
const OPS: readonly OperationDescriptor[] = [
  op(current.name, "workspace"),
  op(updateSettings.name, "workspace"),
  op("template.state", "product-management"),
  op("marketplace.list", "marketplace"),
];
const WIDGETS = Object.entries({
  "ui.alert": AlertPlugin,
  "ui.badge": BadgePlugin,
  "ui.button": ButtonPlugin,
  "ui.card": CardPlugin,
  "ui.disclosure": DisclosurePlugin,
  "ui.field-label": FormPlugin,
  "ui.form-actions": FormPlugin,
  "ui.form-layout": FormPlugin,
  "ui.form-field": FormPlugin,
  "ui.form": FormPlugin,
  "ui.icon": IconPlugin,
  "ui.input": InputPlugin,
  "ui.page-header": PageHeaderPlugin,
  "ui.page-loading": PageLoadingPlugin,
  "ui.textarea": TextareaPlugin,
  "ui.workspace-settings": WorkspaceSettingsPlugin,
  "page.settings": SettingsView,
});
const REPLIES: Readonly<Record<string, GraphRow>> = {
  "template.state": { applied: false, state: null, preset: { id: "product-management", title: "Product management" } },
  "marketplace.list": { sources: [] },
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

async function mountSettings(invoke: UiComponentContext["invoke"]) {
  installLocalization(makeI18n("ru"));
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  const slots = loadSlots(
    WIDGETS.map(([componentId, render], i) => ({ ...react, url: `/c${String(i)}.js`, componentId, render })),
  );
  const extra = { route: ["settings"], pages: [], reload: () => undefined };
  const ctx = buildRootContext(
    slots,
    "page.settings",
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
        SharedReact.createElement(slots.component("page.settings"), { context: ctx }),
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
    setWorkspace: (ws: { id: string }) => {
      if (ws.id === active) return;
      const prev = active;
      active = ws.id;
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
    onActiveChange: host.setWorkspace,
  });
  const kernel = createKernel({
    plugins: [
      storage.plugin,
      workspace.plugin,
      createOperations({
        host,
        providers: [{ token: workspaceOperations, owner: "workspace", prefix: "workspace" }],
        providerAvailability: () => () => true,
        validator: createContractValidator(),
      }),
    ],
    grants: {
      "workspace-storage": { provide: [{ name: "workspace.state", version: "1.0.0" }] },
      workspace: {
        read: [marketplaceCatalog, { name: "workspace.state", version: "1.0.0" }],
        provide: [workspaceOperations],
      },
      operations: { read: [workspaceOperations], provide: [{ name: "operations", version: "1.0.0" }] },
    },
  });
  await kernel.start();
  return {
    kernel,
    call: (operation: typeof current, input: GraphRow) => kernel.use(operations, (api) => operation.call(api, input)),
  };
}

type WsEnv = Awaited<ReturnType<typeof bootWorkspace>>;
function makeWsInvoke(env: WsEnv, calls?: Call[]): UiComponentContext["invoke"] {
  const workspace = new Map([
    [current.name, current],
    [updateSettings.name, updateSettings],
  ]);
  return (name, input) => {
    const data = graphRow.parse(input);
    calls?.push({ op: name, input: data });
    const operation = workspace.get(name);
    return operation ? env.call(operation, data) : Promise.resolve(REPLIES[name] ?? {});
  };
}

async function saveRussianLanguage(env: WsEnv): Promise<void> {
  const calls: Call[] = [];
  location.hash = "#settings?section=space";
  const admin = await mountSettings(makeWsInvoke(env, calls));
  try {
    assert.ok(admin.text().includes("madarch") && admin.text().includes("Пространство"));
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
    assert.ok(calls.some((c) => c.op === updateSettings.name));
  } finally {
    await admin.stop();
  }
}

async function verifyPersistedRussian(stateFile: string): Promise<void> {
  const second = await bootWorkspace(stateFile, "madarch");
  try {
    const reloaded = await second.call(current, {});
    assert.equal(graphRow.parse(reloaded.workspace).contentLanguage, "ru");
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
      await first.call(create, { id: "madarch", name: "madarch", contentLanguage: "en" });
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
