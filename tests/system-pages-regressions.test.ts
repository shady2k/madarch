import type { GraphRow } from "../packages/contracts/graph/src/index.ts";
import PageLoadingPlugin from "../plugins/ui/page-loading/src/browser.tsx";
import "./dom.ts";
import "../plugins/ui/theme-default/src/browser.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { buildRootContext } from "../plugins/interface/web/src/workspace-node-hooks.ts";
import SidebarPlugin from "../plugins/nav/sidebar/src/browser.tsx";
import NavigationUi from "../plugins/ui/navigation/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import PluginDirectory from "../plugins/ui/plugin-directory/src/browser.tsx";
import SearchPlugin from "../plugins/ui/search/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import DropdownMenuPlugin from "../plugins/ui/dropdown-menu/src/browser.tsx";
import TooltipPlugin from "../plugins/ui/tooltip/src/browser.tsx";
import ShellPlugin from "../plugins/ui/shell/src/browser.tsx";
import SpaceSwitcherPlugin from "../plugins/ui/space-switcher/src/browser.tsx";
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import TextareaPlugin from "../plugins/ui/textarea/src/browser.tsx";
import WorkspaceSettingsPlugin from "../plugins/ui/workspace-settings/src/browser.tsx";
import glossaryEn from "../plugins/entity/glossary-term/locales/en.json";
import glossaryRu from "../plugins/entity/glossary-term/locales/ru.json";
import taskEn from "../plugins/entity/task/locales/en.json";
import taskRu from "../plugins/entity/task/locales/ru.json";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import CatalogView from "../plugins/page/catalog/src/browser.tsx";
import CollectionPagePlugin from "../plugins/ui/collection-page/src/browser.tsx";
import CollectionView from "../plugins/ui/collection-view/src/browser.tsx";
import CollectionMessage from "../plugins/ui/collection-message/src/browser.tsx";
import CollectionTools from "../plugins/ui/collection-tools/src/browser.tsx";
import CollectionActions from "../plugins/ui/collection-actions/src/browser.tsx";
import RecordHeader from "../plugins/ui/record-header/src/browser.tsx";
import FieldHeading from "../plugins/ui/field-heading/src/browser.tsx";
import ActionBinding from "../plugins/ui/action-binding/src/browser.tsx";
import InlineContent from "../plugins/ui/inline-content/src/browser.tsx";
import Typography from "../plugins/ui/typography/src/browser.tsx";
import DiagramFrame from "../plugins/ui/diagram-frame/src/browser.tsx";
import Breadcrumb from "../plugins/ui/breadcrumb/src/browser.tsx";
import SchemaViewPlugin from "../plugins/ui/schema-view/src/browser.tsx";
import TypeCatalogPlugin from "../plugins/ui/type-catalog/src/browser.tsx";
import TypeDefinitionPlugin from "../plugins/ui/type-definition/src/browser.tsx";
import SettingsView from "../plugins/page/settings/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = __modules["react-dom/client"] as Pick<typeof import("react-dom/client"), "createRoot">;
const LOCALES = { task: { en: taskEn, ru: taskRu }, "glossary-term": { en: glossaryEn, ru: glossaryRu } } as const;
const op = (name: string, owner: string, label?: string): OperationDescriptor => ({
  name,
  owner,
  description: name,
  ...(label
    ? {
        collection: {
          space: "Entities",
          label,
          columns: ["title"],
          schemaOperation: `${owner}.schema`,
          ...(owner in LOCALES ? { locales: LOCALES[owner as keyof typeof LOCALES] } : {}),
        },
      }
    : {}),
});
const OPS: readonly OperationDescriptor[] = [
  op("task.list", "task", "Tasks"),
  op("task.schema", "task"),
  op("glossary-term.list", "glossary-term", "Glossary"),
  op("glossary-term.schema", "glossary-term"),
  op("graph.counts", "graph-operations"),
  op("workspace.current", "workspace"),
  op("workspace.update-settings", "workspace"),
  op("template.state", "product-management"),
  op("marketplace.list", "marketplace"),
];
const WIDGETS = Object.entries({
  "ui.shell": ShellPlugin,
  "ui.button": ButtonPlugin,
  "ui.card": CardPlugin,
  "ui.badge": BadgePlugin,
  "ui.input": InputPlugin,
  "ui.icon": IconPlugin,
  "ui.search": SearchPlugin,
  "ui.space-switcher": SpaceSwitcherPlugin,
  "nav.sidebar": SidebarPlugin,
  "ui.navigation": NavigationUi,
  "ui.navigation-heading": NavigationUi,
  "ui.project-navigation": NavigationUi,
  "ui.sheet": SheetPlugin,
  "ui.dropdown-menu": DropdownMenuPlugin,
  "ui.tooltip": TooltipPlugin,
  "ui.tabs": TabsPlugin,
  "ui.plugin-directory": PluginDirectory,
  "ui.page-header": PageHeaderPlugin,
  "ui.page-loading": PageLoadingPlugin,
  "ui.form": FormPlugin,
  "ui.field-label": FormPlugin,
  "ui.textarea": TextareaPlugin,
  "ui.workspace-settings": WorkspaceSettingsPlugin,
  "ui.disclosure": DisclosurePlugin,
  "ui.collection-page": CollectionPagePlugin,
  "ui.collection-view": CollectionView,
  "ui.collection-message": CollectionMessage,
  "ui.collection-tools": CollectionTools,
  "ui.collection-actions": CollectionActions,
  "ui.record-header": RecordHeader,
  "ui.field-heading": FieldHeading,
  "ui.action-binding": ActionBinding,
  "ui.inline-content": InlineContent,
  "ui.typography": Typography,
  "ui.diagram-frame": DiagramFrame,
  "ui.breadcrumb": Breadcrumb,
  "ui.schema-view": SchemaViewPlugin,
  "ui.type-catalog": TypeCatalogPlugin,
  "ui.type-definition": TypeDefinitionPlugin,
  "page.catalog": CatalogView,
  "page.settings": SettingsView,
});
const REPLIES: Readonly<Record<string, GraphRow>> = {
  "graph.counts": { "task.list": 18, "glossary-term.list": 5 },
  "glossary-term.schema": { fields: ["identifier", "name"], relations: { out: ["defines"] } },
  "task.schema": { fields: ["title", "status"], relations: { out: ["blocks"] } },
  "template.state": { applied: false, state: null, preset: { id: "product-management", title: "PM" } },
  "marketplace.list": { plugins: [{ id: "system.entity.adr", title: "ADRs", category: "entity" }], sources: [] },
};
const findBtn = (root: ParentNode, label: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent === label);

function makeI18n(): Localization {
  return {
    language: () => "en",
    languages: () => ["ru", "en"],
    select: () => undefined,
    subscribe: () => () => undefined,
    translate: (_ns, dicts, key, vals) =>
      (dicts.en?.[key] ?? key).replace(/{{\s*([\w-]+)\s*}}/g, (m, k: string) =>
        vals && Object.hasOwn(vals, k) ? String(vals[k]) : m,
      ),
  };
}

function makeMediaStub(desktop: boolean) {
  const prev = window.matchMedia;
  window.matchMedia = (query: string) =>
    ({
      matches: query.includes("901px") ? desktop : false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList;
  return () => {
    window.matchMedia = prev;
  };
}

async function mountPage(id: string, route: readonly string[], withShell = false, props = {}) {
  installLocalization(makeI18n());
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  const slots = loadSlots(
    WIDGETS.map(([componentId, render], i) => ({ ...react, url: `/c${String(i)}.js`, componentId, render })),
  );
  const invoke = (name: string) => Promise.resolve(REPLIES[name] ?? {});
  const extra = { route, pages: [], reload: () => undefined };
  const ctx = buildRootContext(slots, id, { operations: OPS, signal: new AbortController().signal }, invoke, extra);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const view = SharedReact.createElement(slots.component(id), { context: ctx, ...props });
  const body = withShell
    ? SharedReact.createElement(
        "div",
        null,
        SharedReact.createElement(slots.component("ui.shell"), { context: ctx }),
        view,
      )
    : view;
  await SharedReact.act(async () => {
    root.render(SharedReact.createElement(UiRuntimeContext.Provider, { value: ctx }, body));
    await new Promise((r) => setTimeout(r, 15));
  });
  const stop = async () => {
    await SharedReact.act(() => {
      root.unmount();
    });
    host.remove();
    installLocalization(undefined);
  };
  return { host, stop };
}

void test("header theme toggle and personal settings stay synchronized", async () => {
  delete document.documentElement.dataset.theme;
  localStorage.removeItem("madarch.color-theme");
  const restoreMedia = makeMediaStub(true);
  location.hash = "#settings?tab=personal";
  const view = await mountPage("page.settings", ["settings"], true);
  try {
    assert.equal(findBtn(view.host, "Light")?.getAttribute("aria-pressed"), "true");
    assert.equal(findBtn(view.host, "Dark")?.getAttribute("aria-pressed"), "false");
    const toggle = view.host.querySelector<HTMLButtonElement>('[data-testid="theme-toggle"]');
    assert.ok(toggle);
    await SharedReact.act(() => {
      toggle.click();
    });
    assert.equal(document.documentElement.dataset.theme, "dark");
    assert.equal(localStorage.getItem("madarch.color-theme"), "dark");
    assert.equal(findBtn(view.host, "Dark")?.getAttribute("aria-pressed"), "true");
    assert.equal(findBtn(view.host, "Light")?.getAttribute("aria-pressed"), "false");
    await SharedReact.act(() => {
      findBtn(view.host, "Light")?.click();
    });
    assert.equal(document.documentElement.dataset.theme, "light");
    assert.equal(localStorage.getItem("madarch.color-theme"), "light");
    assert.equal(findBtn(view.host, "Light")?.getAttribute("aria-pressed"), "true");
  } finally {
    location.hash = "";
    delete document.documentElement.dataset.theme;
    localStorage.removeItem("madarch.color-theme");
    restoreMedia();
    await view.stop();
  }
});

void test("catalog lists types without a permanent detail column on desktop and mobile", async () => {
  for (const isDesktop of [true, false]) {
    sessionStorage.clear();
    const restore = makeMediaStub(isDesktop);
    const view = await mountPage("page.catalog", ["catalog"], false, {
      catalog: PRODUCT_MANAGEMENT_PRESET.views.catalog,
    });
    try {
      assert.equal(document.querySelector(".cat-preview"), null);
      const allAreas = [...view.host.querySelectorAll("button[aria-pressed]")].find((b) =>
        b.textContent.startsWith("All areas"),
      );
      assert.equal(allAreas?.getAttribute("aria-pressed"), "true");
      const aboutBtn = view.host.querySelector<HTMLButtonElement>('[data-testid="catalog-row-glossary-term"] button');
      assert.ok(aboutBtn);
      await SharedReact.act(() => {
        aboutBtn.click();
      });
      assert.ok(document.querySelector('[data-testid="catalog-type-page"]'));
      assert.equal(document.querySelector('[role="dialog"]'), null);
    } finally {
      restore();
      await view.stop();
      sessionStorage.clear();
    }
  }
});
