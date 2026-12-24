import { installDom } from "./helpers/dom.ts";
installDom();
import assert from "node:assert/strict";
import { test } from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { OperationDescriptor } from "@madarch/contract-operations";
import {
  buildUiSlots,
  hashHref,
  type UiComponentContext,
  type UiExtension,
  type UiOperationInfo,
} from "@madarch/contract-ui";
import { __modules } from "../plugins/interface/web/src/browser-modules.ts";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { buildRootContext } from "../plugins/interface/web/src/workspace-node-hooks.ts";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import CollectionViewPlugin from "../plugins/ui/collection-view/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import SkeletonPlugin from "../plugins/ui/skeleton/src/browser.tsx";
import { createSettingsPage } from "../plugins/page/settings/src/index.ts";

const op = (name: string, group: string, title = name): OperationDescriptor => ({
  name,
  kind: "query",
  scope: "workspace",
  description: name,
  group,
  title,
  inputSchema: { type: "object" },
  outputSchema: { type: "object" },
});

const ADMIN_OPS: readonly OperationDescriptor[] = [
  op("workspace.current", "workspace"),
  op("workspace.update-settings", "workspace"),
  op("workspace.navigation", "workspace"),
  op("template.state", "template"),
  op("template.configure", "template"),
  op("pairing.approve", "pairing"),
  op("marketplace.list", "marketplace"),
  op("graph.counts", "graph"),
  op("events.list", "events", "События"),
];

const NON_ADMIN_OPS: readonly OperationDescriptor[] = [op("workspace.current", "workspace")];

const DATA: Readonly<Record<string, unknown>> = {
  "workspace.current": {
    workspace: { id: "w1", name: "madarch", contentLanguage: "ru", timeZone: "UTC", plugins: [] },
  },
  "template.state": { applied: true, preset: { id: "product-management", title: "Product management" } },
  "marketplace.list": {
    sources: [{ id: "team", label: "Team", url: "https://catalog.example/team" }],
  },
  "graph.counts": {},
};

const WIDGETS = Object.entries({
  "ui.alert": AlertPlugin,
  "ui.badge": BadgePlugin,
  "ui.button": ButtonPlugin,
  "ui.card": CardPlugin,
  "ui.collection-view": CollectionViewPlugin,
  "ui.disclosure": DisclosurePlugin,
  "ui.field-label": FormPlugin,
  "ui.form": FormPlugin,
  "ui.icon": IconPlugin,
  "ui.input": InputPlugin,
  "ui.page-header": PageHeaderPlugin,
  "ui.skeleton": SkeletonPlugin,
  "ui.textarea": InputPlugin,
});

function operationInfo(ops: readonly OperationDescriptor[]): readonly UiOperationInfo[] {
  return ops.map(({ name, kind, group, title, description }) => ({
    name,
    kind,
    group,
    title: title ?? name,
    description,
  }));
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function mountComponent(
  componentId: string,
  ops: readonly OperationDescriptor[],
  invoke?: (name: string, input: unknown) => Promise<unknown>,
) {
  const settings = createSettingsPage() as unknown as UiExtension;
  const slots = buildUiSlots([settings]);
  __modules.clear();
  for (const [id, fn] of WIDGETS) __modules.set(id, { default: fn });
  const loaded = await loadSlots(slots);
  const comp = loaded.reactComponents.get(componentId);
  assert.ok(comp, `missing component ${componentId}`);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const ctx: UiComponentContext = buildRootContext({
    route: ["settings"],
    operations: operationInfo(ops),
    slots,
    invoke: invoke ?? (async (name) => DATA[name] ?? null),
    signal: new AbortController().signal,
    activeLocale: "ru",
    hasReactComponent: (id) => loaded.reactComponents.has(id),
    component: () => () => null,
  });
  const renderWith = async (nextCtx: UiComponentContext) => {
    await act(async () => {
      root.render(createElement(UiRuntimeContext.Provider, { value: loaded }, createElement(comp, { context: nextCtx })));
    });
    await flush();
  };
  await renderWith(ctx);
  return {
    host,
    ctx,
    renderWith,
    text: () => host.textContent ?? "",
    dispose: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
}

function makeCtx(ops: readonly OperationDescriptor[], locale: string, invoke: (name: string, input: unknown) => Promise<unknown>) {
  const settings = createSettingsPage() as unknown as UiExtension;
  const slots = buildUiSlots([settings]);
  return buildRootContext({
    route: ["settings"],
    operations: operationInfo(ops),
    slots,
    invoke,
    signal: new AbortController().signal,
    activeLocale: locale,
    hasReactComponent: () => false,
    component: () => () => null,
  });
}

void test("settings sidebar replaces left menu with back link, personal and admin groups", async () => {
  location.hash = "#settings?section=plugins";
  const view = await mountComponent("page.settings.sidebar", ADMIN_OPS);
  try {
    const back = view.host.querySelector<HTMLAnchorElement>(`[data-testid="settings-back-to-space"]`);
    assert.ok(back);
    assert.equal(back.getAttribute("href"), "#");
    assert.equal(back.textContent?.trim(), "Назад к пространству");
    const personal = [...view.host.querySelectorAll(`[data-settings-group="personal"] [data-settings-nav]`)].map((el) =>
      el.textContent?.trim(),
    );
    const admin = [...view.host.querySelectorAll(`[data-settings-group="admin"] [data-settings-nav]`)].map((el) =>
      el.textContent?.trim(),
    );
    assert.deepEqual(personal, ["Интерфейс"]);
    assert.deepEqual(admin, ["Пространство", "Навигация", "Подключение", "Плагины", "Каталоги плагинов"]);
    const active = view.host.querySelector(`[data-settings-nav="plugins"]`);
    assert.equal(active?.getAttribute("aria-current"), "page");
  } finally {
    await view.dispose();
  }
});

void test("settings sidebar hides admin group for non-admin users", async () => {
  location.hash = "#settings?section=space";
  const view = await mountComponent("page.settings.sidebar", NON_ADMIN_OPS);
  try {
    assert.equal(view.host.querySelector(`[data-settings-group="admin"]`), null);
    const active = view.host.querySelector(`[data-settings-nav="interface"]`);
    assert.equal(active?.getAttribute("aria-current"), "page");
  } finally {
    await view.dispose();
  }
});

void test("settings view uses a named section without tabpanel role and hides header entity catalog button", async () => {
  location.hash = "#settings?section=space";
  const view = await mountComponent("page.settings", ADMIN_OPS);
  try {
    assert.equal(view.host.querySelector('[role="tabpanel"]'), null);
    const section = view.host.querySelector<HTMLElement>('[data-settings-section="space"]');
    assert.ok(section);
    const labelledBy = section.getAttribute("aria-labelledby");
    assert.ok(labelledBy);
    assert.ok(view.host.querySelector(`#${CSS.escape(labelledBy)}`));
    assert.equal(view.host.querySelector(`a[href="${hashHref("catalog")}"]`), null);
    assert.equal(view.host.querySelector(".pref-side"), null);
  } finally {
    await view.dispose();
  }
});

void test("mobile index renders ui.card map links with UI Kit focus ring", async () => {
  location.hash = "#settings";
  const view = await mountComponent("page.settings", ADMIN_OPS);
  try {
    const mobile = view.host.querySelector(`[data-testid="settings-mobile-index"]`);
    assert.ok(mobile);
    const links = [...mobile.querySelectorAll("a[href^='#settings?section=']")];
    assert.equal(links.length, 6);
    for (const link of links) {
      assert.ok(link.className.includes("focus-visible:ring-2"), `missing focus ring: ${link.className}`);
    }
  } finally {
    await view.dispose();
  }
});

void test("catalogs section deduplicates in-flight marketplace.list requests across switches", async () => {
  let calls = 0;
  let resolve!: (value: unknown) => void;
  const pending = new Promise<unknown>((r) => {
    resolve = r;
  });
  location.hash = "#settings?section=catalogs";
  const view = await mountComponent("page.settings", ADMIN_OPS, async (name) => {
    if (name === "marketplace.list") {
      calls += 1;
      return pending;
    }
    return DATA[name] ?? null;
  });
  try {
    assert.equal(calls, 1);
    await act(async () => {
      location.hash = "#settings?section=pairing";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await flush();
    await act(async () => {
      location.hash = "#settings?section=catalogs";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await flush();
    assert.equal(calls, 1, "in-flight marketplace.list request should be reused");
    resolve({ sources: [{ id: "delayed", label: "Delayed", url: "https://catalog.example/delayed" }] });
    await flush();
    assert.ok(view.text().includes("Delayed"));
  } finally {
    await view.dispose();
  }
});

void test("catalogs section distinguishes errors from empty results and allows retry", async () => {
  let attempt = 0;
  location.hash = "#settings?section=catalogs";
  const view = await mountComponent("page.settings", ADMIN_OPS, async (name) => {
    if (name === "marketplace.list") {
      attempt += 1;
      if (attempt === 1) throw new Error("network down");
      return { sources: [{ id: "recovered", label: "Recovered", url: "https://catalog.example/recovered" }] };
    }
    return DATA[name] ?? null;
  });
  try {
    assert.equal(attempt, 1);
    assert.ok(view.text().includes("Не удалось загрузить внешние каталоги плагинов."));
    const retry = [...view.host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Повторить");
    assert.ok(retry, "retry button should be rendered");
    await act(async () => {
      retry.click();
    });
    await flush();
    assert.equal(attempt, 2);
    assert.ok(view.text().includes("Recovered"));
  } finally {
    await view.dispose();
  }
});

void test("plugins section re-reads plugins when context changes (e.g. locale switch)", async () => {
  let pluginReads = 0;
  const invoke = async (name: string) => {
    if (name === "workspace.plugins") {
      pluginReads += 1;
      return { plugins: [] };
    }
    return DATA[name] ?? null;
  };
  const ops = [...ADMIN_OPS, op("workspace.plugins", "workspace")];
  location.hash = "#settings?section=plugins";
  const view = await mountComponent("page.settings", ops, invoke);
  try {
    assert.equal(pluginReads, 1);
    const nextCtx = makeCtx(ops, "en", invoke);
    await view.renderWith(nextCtx);
    assert.equal(pluginReads, 2, "plugins should be re-read when context changes");
  } finally {
    await view.dispose();
  }
});
