import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { buildRootContext } from "../plugins/interface/web/src/workspace-node-hooks.ts";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import LanguageSwitcher from "../plugins/ui/language-switcher/src/browser.tsx";
import SearchPlugin from "../plugins/ui/search/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import ShellPlugin from "../plugins/ui/shell/src/browser.tsx";
import SpaceSwitcherPlugin from "../plugins/ui/space-switcher/src/browser.tsx";
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import ChoiceMenuPlugin from "../plugins/ui/choice-menu/src/browser.tsx";
import SettingsSidebar from "../plugins/page/settings/src/sidebar.tsx";
import NavigationUi from "../plugins/ui/navigation/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { createRoot } = __modules["react-dom/client"] as {
  readonly createRoot: (el: Element) => { render(node: unknown): void; unmount(): void };
};

const makeI18n = (): Localization => ({
  language: () => "ru",
  languages: () => ["ru", "en"],
  select: () => undefined,
  subscribe: () => () => undefined,
  translate: (_ns, dicts, key) => dicts.ru?.[key] ?? dicts.en?.[key] ?? key,
});

function DefaultSidebar() {
  return SharedReact.createElement("div", { "data-testid": "default-sidebar" }, "workspace-nav");
}

const OPS: readonly OperationDescriptor[] = [
  { name: "workspace.current", owner: "workspace", description: "ws" },
  { name: "workspace.update-settings", owner: "workspace", description: "update" },
];

const BASE_ENTRIES = [
  ["ui.button", ButtonPlugin],
  ["ui.choice-menu", ChoiceMenuPlugin],
  ["ui.icon", IconPlugin],
  ["ui.language-switcher", LanguageSwitcher],
  ["ui.search", SearchPlugin],
  ["ui.sheet", SheetPlugin],
  ["ui.shell", ShellPlugin],
  ["ui.space-switcher", SpaceSwitcherPlugin],
  ["ui.tabs", TabsPlugin],
  ["nav.sidebar", DefaultSidebar],
  ["ui.navigation", NavigationUi],
  ["ui.navigation-heading", NavigationUi],
  ["ui.project-navigation", NavigationUi],
] as const;

type TestActivePage = {
  pageId: string;
  route: readonly string[];
  page: { id: string; title: string; nav?: { sidebar?: string }; nodes: readonly [] };
};

async function mountShell(activePage: TestActivePage, includeCustomSidebar = true) {
  installLocalization(makeI18n());
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  const entries = includeCustomSidebar
    ? [...BASE_ENTRIES, ["page.settings.sidebar", SettingsSidebar] as const]
    : BASE_ENTRIES;
  const slots = loadSlots(
    entries.map(([componentId, render], i) => ({ ...react, url: `/s${String(i)}.js`, componentId, render })),
  );
  const ctx = buildRootContext(
    slots,
    "ui.shell",
    { operations: OPS, signal: new AbortController().signal },
    () => Promise.resolve({}),
    { route: activePage.route, pages: [], reload: () => undefined },
  );
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await SharedReact.act(async () => {
    root.render(
      SharedReact.createElement(
        UiRuntimeContext.Provider,
        { value: ctx },
        SharedReact.createElement(slots.component("ui.shell"), { route: activePage.route, activePage }),
      ),
    );
    await new Promise((r) => setTimeout(r, 10));
  });
  return {
    host,
    stop: async () => {
      await SharedReact.act(() => {
        root.unmount();
      });
      host.remove();
      installLocalization(undefined);
    },
  };
}

void test("ui.shell replaces nav.sidebar when activePage declares nav.sidebar", async () => {
  location.hash = "#settings?section=space";
  const view = await mountShell({
    pageId: "settings",
    route: ["settings"],
    page: { id: "settings", title: "Настройки", nav: { sidebar: "page.settings.sidebar" }, nodes: [] },
  });
  try {
    assert.ok(view.host.querySelector(`[data-testid="settings-sidebar"]`));
    assert.equal(view.host.querySelector(`[data-testid="default-sidebar"]`), null);
  } finally {
    location.hash = "";
    await view.stop();
  }
});

void test("ui.shell falls back to nav.sidebar when custom sidebar is absent", async () => {
  const view = await mountShell(
    {
      pageId: "settings",
      route: ["settings"],
      page: { id: "settings", title: "Настройки", nav: { sidebar: "page.settings.sidebar" }, nodes: [] },
    },
    false,
  );
  try {
    assert.ok(view.host.querySelector(`[data-testid="default-sidebar"]`));
    assert.equal(view.host.querySelector(`[data-testid="settings-sidebar"]`), null);
  } finally {
    await view.stop();
  }
});
