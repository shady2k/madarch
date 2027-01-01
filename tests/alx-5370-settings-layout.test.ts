import type { GraphRow } from "../packages/contracts/graph/src/index.ts";
import { reactInputProps } from "../test-support/react-input-props.ts";
import PageLoadingPlugin from "../plugins/ui/page-loading/src/browser.tsx";
import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { installLocalization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { buildRootContext } from "../plugins/interface/web/src/workspace-node-hooks.ts";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import CollectionViewPlugin from "../plugins/ui/collection-view/src/browser.tsx";
import DefinitionListPlugin from "../plugins/ui/definition-list/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import FilterBarPlugin from "../plugins/ui/filter-bar/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import PluginDirectoryPlugin from "../plugins/ui/plugin-directory/src/browser.tsx";
import PluginSwitchPlugin from "../plugins/ui/plugin-switch/src/browser.tsx";
import StackPlugin from "../plugins/ui/stack/src/browser.tsx";
import TablePlugin from "../plugins/ui/table/src/browser.tsx";
import TextareaPlugin from "../plugins/ui/textarea/src/browser.tsx";
import WorkspaceSettingsPlugin from "../plugins/ui/workspace-settings/src/browser.tsx";
import SettingsView from "../plugins/page/settings/src/browser.tsx";
import SettingsSidebar from "../plugins/page/settings/src/sidebar.tsx";
import NavigationUi from "../plugins/ui/navigation/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { createRoot } = __modules["react-dom/client"] as typeof import("react-dom/client");

const op = (name: string, owner: string): OperationDescriptor => ({ name, owner, description: name });
const workspaceCurrent = op("workspace.current", "workspace");
const workspacePlugins = op("workspace.plugins", "workspace");
const updatePlugins = op("workspace.update-plugins", "workspace");
const marketplaceList = op("marketplace.list", "marketplace");
const ADMIN_OPS: readonly OperationDescriptor[] = [
  workspaceCurrent,
  op("workspace.update-settings", "workspace"),
  op("workspace.navigation", "workspace"),
  op("template.state", "product-management"),
  marketplaceList,
  op("pairing.approve", "auth"),
  op("graph.counts", "graph"),
];
const NON_ADMIN_OPS: readonly OperationDescriptor[] = [workspaceCurrent];

const DATA: Readonly<Record<string, GraphRow>> = {
  "workspace.current": {
    workspace: {
      id: "madarch",
      name: "madarch",
      template: "product-management",
      contentLanguage: "en",
      translationLanguages: ["en"],
      plugins: [],
    },
  },
  "template.state": { applied: false, state: null, preset: { id: "product-management", title: "Product management" } },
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
  "ui.definition-list": DefinitionListPlugin,
  "ui.disclosure": DisclosurePlugin,
  "ui.field-label": FormPlugin,
  "ui.form-actions": FormPlugin,
  "ui.form-layout": FormPlugin,
  "ui.form-field": FormPlugin,
  "ui.filter-bar": FilterBarPlugin,
  "ui.form": FormPlugin,
  "ui.icon": IconPlugin,
  "ui.input": InputPlugin,
  "ui.page-header": PageHeaderPlugin,
  "ui.plugin-directory": PluginDirectoryPlugin,
  "ui.plugin-switch": PluginSwitchPlugin,
  "ui.page-loading": PageLoadingPlugin,
  "ui.stack": StackPlugin,
  "ui.table": TablePlugin,
  "ui.textarea": TextareaPlugin,
  "ui.workspace-settings": WorkspaceSettingsPlugin,
  "page.settings": SettingsView,
  "page.settings.sidebar": SettingsSidebar,
  "ui.navigation": NavigationUi,
  "ui.navigation-heading": NavigationUi,
  "ui.project-navigation": NavigationUi,
});

function makeI18n(): Localization {
  return {
    language: () => "ru",
    languages: () => ["ru", "en"],
    select: () => undefined,
    subscribe: () => () => undefined,
    translate: (_ns, dicts, key, vals) =>
      (dicts.ru?.[key] ?? dicts.en?.[key] ?? key).replace(/{{\s*([\w-]+)\s*}}/g, (m, k: string) =>
        vals && Object.hasOwn(vals, k) ? String(vals[k]) : m,
      ),
  };
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await SharedReact.act(async () => {
      await Promise.resolve();
    });
  }
}

function buildMountedContext(
  componentId: string,
  ops: readonly OperationDescriptor[],
  invoke?: (name: string) => Promise<GraphRow>,
) {
  installLocalization(makeI18n());
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  const slots = loadSlots(
    WIDGETS.map(([id, render], i) => ({ ...react, url: `/c${String(i)}.js`, componentId: id, render })),
  );
  const runInvoke = invoke ?? ((name: string) => Promise.resolve(DATA[name] ?? {}));
  const extra = { route: ["settings"], pages: [], reload: () => undefined };
  const ctx = buildRootContext(
    slots,
    componentId,
    { operations: ops, signal: new AbortController().signal },
    runInvoke,
    extra,
  );
  return { slots, ctx };
}

async function mountComponent(
  componentId: string,
  ops: readonly OperationDescriptor[],
  invoke?: (name: string) => Promise<GraphRow>,
) {
  const { slots, ctx } = buildMountedContext(componentId, ops, invoke);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const renderWith = async (nextCtx: typeof ctx) => {
    const view = SharedReact.createElement(
      UiRuntimeContext.Provider,
      { value: nextCtx },
      SharedReact.createElement(slots.component(componentId), { context: nextCtx }),
    );
    await SharedReact.act(() => {
      root.render(view);
    });
    await flush();
  };
  await renderWith(ctx);
  return {
    host,
    slots,
    ctx,
    renderWith,
    text: () => host.textContent,
    dispose: async () => {
      await SharedReact.act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

void test("settings sidebar replaces left menu with back link, personal and admin groups", async () => {
  location.hash = "#settings?section=plugins";
  const view = await mountComponent("page.settings.sidebar", ADMIN_OPS);
  try {
    const back = view.host.querySelector<HTMLAnchorElement>(`[data-testid="settings-back-to-space"]`);
    assert.ok(back);
    assert.equal(back.getAttribute("href"), "#");
    assert.equal(back.textContent.trim(), "Назад к пространству");
    const personal = [...view.host.querySelectorAll(`[data-settings-group="personal"] [data-settings-nav]`)].map((el) =>
      el.textContent.trim(),
    );
    const admin = [...view.host.querySelectorAll(`[data-settings-group="admin"] [data-settings-nav]`)].map((el) =>
      el.textContent.trim(),
    );
    assert.deepEqual(personal, ["Интерфейс"]);
    assert.deepEqual(admin, ["ИИ-агент", "Пространство", "Навигация", "Подключение", "Плагины", "Каталоги плагинов"]);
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
    assert.ok(view.host.querySelector(`[id="${labelledBy}"]`));
    assert.equal(view.host.querySelector(`a[href="#catalog"]`), null);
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
    assert.deepEqual(
      links.map((link) => link.getAttribute("href")),
      ["interface", "ai-agent", "space", "navigation", "pairing", "plugins", "catalogs"].map(
        (section) => `#settings?section=${section}`,
      ),
    );
    for (const link of links) {
      assert.ok(link.className.includes("focus-visible:ring-2"), `missing focus ring: ${link.className}`);
    }
  } finally {
    await view.dispose();
  }
});

void test("catalogs section deduplicates in-flight marketplace.list requests across switches", async () => {
  let calls = 0;
  let resolve!: (value: GraphRow) => void;
  const pending = new Promise<GraphRow>((r) => {
    resolve = r;
  });
  location.hash = "#settings?section=catalogs";
  const view = await mountComponent("page.settings", ADMIN_OPS, async (name) => {
    if (name === marketplaceList.name) {
      calls += 1;
      return pending;
    }
    return DATA[name] ?? {};
  });
  try {
    assert.equal(calls, 1);
    await SharedReact.act(() => {
      location.hash = "#settings?section=pairing";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await flush();
    await SharedReact.act(() => {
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
  const view = await mountComponent("page.settings", ADMIN_OPS, (name) => {
    if (name === marketplaceList.name) {
      attempt += 1;
      if (attempt === 1) return Promise.reject(new Error("network down"));
      return Promise.resolve({
        sources: [{ id: "recovered", label: "Recovered", url: "https://catalog.example/recovered" }],
      });
    }
    return Promise.resolve(DATA[name] ?? {});
  });
  try {
    assert.equal(attempt, 1);
    assert.ok(view.text().includes("Не удалось загрузить внешние каталоги плагинов."));
    const retry = [...view.host.querySelectorAll("button")].find((b) => b.textContent.trim() === "Повторить");
    assert.ok(retry, "retry button should be rendered");
    await SharedReact.act(() => {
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
  const invoke = (name: string) => {
    if (name === workspacePlugins.name) {
      pluginReads += 1;
      return Promise.resolve({ plugins: [] });
    }
    return Promise.resolve(DATA[name] ?? {});
  };
  const ops = [...ADMIN_OPS, workspacePlugins];
  location.hash = "#settings?section=plugins";
  const view = await mountComponent("page.settings", ops, invoke);
  try {
    assert.equal(pluginReads, 1);
    const nextCtx = buildRootContext(
      view.slots,
      "page.settings",
      { operations: ops, signal: new AbortController().signal },
      invoke,
      { route: ["settings"], pages: [], reload: () => undefined },
    );
    await view.renderWith(nextCtx);
    assert.equal(pluginReads, 2, "plugins should be re-read when context changes");
  } finally {
    await view.dispose();
  }
});

void test("madarch connect CLI link opens the pairing approval form", async () => {
  const clientSrc = readFileSync(new URL("../apps/madarch/src/client.ts", import.meta.url), "utf8");
  const match = /Open \$\{origin\}\/(#settings\?[^ ]+) and approve this pairing code/.exec(clientSrc);
  assert.ok(match?.[1], "CLI pairing prompt should print a settings hash link");
  assert.equal(match[1], "#settings?section=pairing");
  location.hash = match[1];
  const view = await mountComponent("page.settings", ADMIN_OPS);
  try {
    assert.ok(view.host.querySelector(`[data-settings-section="pairing"]`), "pairing section should be active");
    assert.ok(view.host.querySelector("form"), "pairing approval form should be rendered");
  } finally {
    await view.dispose();
  }
});

function makeContext(
  view: Awaited<ReturnType<typeof mountComponent>>,
  ops: readonly OperationDescriptor[],
  signal: AbortSignal,
  invoke: (name: string) => Promise<GraphRow>,
) {
  return buildRootContext(view.slots, "page.settings", { operations: ops, signal }, invoke, {
    route: ["settings"],
    pages: [],
    reload: () => undefined,
  });
}

void test("aborted space request is neither cached nor reused after returning", async () => {
  let spaceCalls = 0;
  let rejectFirst!: (err: DOMException) => void;
  const invoke = (name: string) => {
    if (name !== workspaceCurrent.name) return Promise.resolve(DATA[name] ?? {});
    spaceCalls += 1;
    return spaceCalls === 1
      ? new Promise<GraphRow>((_, reject) => {
          rejectFirst = reject;
        })
      : Promise.resolve(DATA[workspaceCurrent.name] ?? {});
  };
  location.hash = "#settings?section=interface";
  const firstController = new AbortController();
  const view = await mountComponent("page.settings", ADMIN_OPS, invoke);
  try {
    await view.renderWith(makeContext(view, ADMIN_OPS, firstController.signal, invoke));
    await SharedReact.act(() => {
      location.hash = "#settings?section=space";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await flush();
    assert.equal(spaceCalls, 1, "initial space read should start");
    firstController.abort();
    rejectFirst(new DOMException("Aborted", "AbortError"));
    await flush();
    await view.renderWith(makeContext(view, ADMIN_OPS, new AbortController().signal, invoke));
    assert.equal(spaceCalls, 2, "fresh context should re-read space after aborted request");
    assert.ok(view.text().includes("madarch"), "recovered space data should be rendered");
  } finally {
    await view.dispose();
  }
});

void test("mobile settings index shows descriptions and uses shell md breakpoint", async () => {
  location.hash = "#settings";
  const view = await mountComponent("page.settings", ADMIN_OPS);
  try {
    const index = view.host.querySelector(`[data-testid="settings-mobile-index"]`);
    assert.ok(index, "mobile index should render");
    const wrapper = index.parentElement;
    assert.ok(wrapper?.className.includes("md:hidden"), "mobile index should use md:hidden to match ui.shell");
    assert.ok(!wrapper?.className.includes("min-[901px]:hidden"), "old 901px breakpoint should not be used");
    assert.ok(
      view.text().includes("Язык интерфейса") || view.text().includes("Interface language"),
      "mobile section cards should render description text",
    );
  } finally {
    await view.dispose();
  }
});

async function typeSearch(input: HTMLInputElement, value: string) {
  await SharedReact.act(() => {
    input.value = value;
    const onChange = reactInputProps(input)?.onChange;
    if (onChange) onChange({ target: input, currentTarget: input });
    else input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await flush();
}

const PLUGIN_FIXTURE = {
  plugins: [
    {
      id: "alpha",
      title: "Alpha Plugin",
      description: "First test plugin",
      category: "entities",
      available: true,
      enabled: true,
      required: false,
      enables: [],
      dependents: [],
    },
    {
      id: "beta",
      title: "Beta Plugin",
      description: "Second test plugin",
      category: "entities",
      available: true,
      enabled: false,
      required: false,
      enables: [],
      dependents: [],
    },
  ],
};

async function clickPluginDisable(host: HTMLElement) {
  const toggle = host.querySelector<HTMLButtonElement>(`[data-settings-section="plugins"] button[role="switch"]`);
  assert.ok(toggle, "plugin switch should exist");
  await SharedReact.act(() => {
    toggle.click();
  });
  await flush();
  const confirm = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent.trim() === "Выключить",
  );
  if (confirm) {
    await SharedReact.act(() => {
      confirm.click();
    });
    await flush();
  }
}

void test("plugin toggle failure preserves search filter, error alert, and avoids duplicate read", async () => {
  let pluginReads = 0;
  const ops = [...ADMIN_OPS, workspacePlugins, updatePlugins];
  const invoke = (name: string) => {
    if (name === workspacePlugins.name) {
      pluginReads += 1;
      return Promise.resolve(PLUGIN_FIXTURE);
    }
    return name === updatePlugins.name ? Promise.reject(new Error("write failed")) : Promise.resolve(DATA[name] ?? {});
  };
  location.hash = "#settings?section=plugins";
  const view = await mountComponent("page.settings", ops, invoke);
  try {
    const input = view.host.querySelector("input");
    assert.ok(input, "search input should exist");
    await typeSearch(input, "Alpha");
    assert.equal(view.host.querySelectorAll(`button[role="switch"]`).length, 1, "search should filter plugin list");
    await clickPluginDisable(view.host);
    assert.equal(pluginReads, 2, "toggle should re-read plugins once, not twice");
    assert.equal(view.host.querySelector("input")?.value, "Alpha", "search query should be preserved after toggle");
    assert.ok(view.host.querySelector(`[role="alert"]`), "error alert should stay visible after failed toggle");
  } finally {
    await view.dispose();
  }
});

void test("plugins slice keeps list when workspaceId resolves undefined to actual and reloads on switch", async () => {
  let pluginReads = 0;
  const ops = [...ADMIN_OPS, workspacePlugins];
  const invoke = (name: string) => {
    if (name === workspacePlugins.name) pluginReads += 1;
    return Promise.resolve(name === workspacePlugins.name ? PLUGIN_FIXTURE : (DATA[name] ?? {}));
  };
  location.hash = "#settings?section=plugins";
  const view = await mountComponent("page.settings", ops, invoke);
  try {
    const baseCtx = makeContext(view, ops, new AbortController().signal, invoke);
    await view.renderWith(baseCtx);
    await flush();
    const input = view.host.querySelector("input");
    assert.ok(input, "search input should exist");
    await typeSearch(input, "Alpha");
    const navWs1 = {
      principalId: baseCtx.navigation?.principalId ?? "test-principal",
      navigation: null,
      ...baseCtx.navigation,
      workspaceId: "ws-1",
    };
    Reflect.set(baseCtx, "navigation", navWs1);
    await view.renderWith(baseCtx);
    await flush();
    const readsAtWs1 = pluginReads;
    assert.equal(view.host.querySelector("input")?.value, "Alpha", "search input should stay mounted");
    assert.ok(view.text().includes("Alpha Plugin"), "plugin list should stay visible without skeleton");
    await view.renderWith({ ...baseCtx, navigation: { ...navWs1, workspaceId: "ws-2" } });
    await flush();
    assert.equal(pluginReads, readsAtWs1 + 1, "switching ws-1 -> ws-2 should trigger a fresh read");
  } finally {
    await view.dispose();
  }
});
