import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiPageDefinition } from "../packages/contracts/ui/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { translateNavPages } from "../plugins/interface/web/src/translate-operations.ts";
import { buildRootContext } from "../plugins/interface/web/src/workspace-node-hooks.ts";
import SidebarPlugin from "../plugins/nav/sidebar/src/browser.tsx";
import NavigationUi from "../plugins/ui/navigation/src/browser.tsx";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import DropdownMenuPlugin from "../plugins/ui/dropdown-menu/src/browser.tsx";
import TooltipPlugin from "../plugins/ui/tooltip/src/browser.tsx";
import SkeletonPlugin from "../plugins/ui/skeleton/src/browser.tsx";
import TextareaPlugin from "../plugins/ui/textarea/src/browser.tsx";
import glossaryEn from "../plugins/entity/glossary-term/locales/en.json";
import glossaryRu from "../plugins/entity/glossary-term/locales/ru.json";
import taskEn from "../plugins/entity/task/locales/en.json";
import taskRu from "../plugins/entity/task/locales/ru.json";
import CatalogView from "../plugins/page/catalog/src/browser.tsx";
import CollectionPagePlugin from "../plugins/ui/collection-page/src/browser.tsx";
import CollectionTools from "../plugins/ui/collection-tools/src/browser.tsx";
import CollectionActions from "../plugins/ui/collection-actions/src/browser.tsx";
import CollectionMessage from "../plugins/ui/collection-message/src/browser.tsx";
import TypeCatalogPlugin from "../plugins/ui/type-catalog/src/browser.tsx";
import { createCatalog } from "../plugins/page/catalog/src/index.ts";
import { createSettings } from "../plugins/page/settings/src/index.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = __modules["react-dom/client"] as {
  readonly createRoot: (el: Element) => { render(node: unknown): void; unmount(): void };
};
const LOCALES = { task: { en: taskEn, ru: taskRu }, "glossary-term": { en: glossaryEn, ru: glossaryRu } } as const;
const col = (space: string, label: string, owner: keyof typeof LOCALES) => ({
  space,
  label,
  columns: ["title"],
  schemaOperation: `${owner}.schema`,
  ...(owner === "glossary-term" ? { titleField: "name", summaryField: "definition" } : {}),
  locales: LOCALES[owner],
});
const op = (name: string, owner: string, c?: ReturnType<typeof col>): OperationDescriptor => ({
  name,
  owner,
  description: name,
  ...(c ? { collection: c } : {}),
});
const OPS: readonly OperationDescriptor[] = [
  op("task.list", "task", col("Entities", "Tasks", "task")),
  op("task.schema", "task"),
  op("glossary-term.list", "glossary-term", col("Entities", "Glossary", "glossary-term")),
  op("glossary-term.schema", "glossary-term"),
  op("glossary-term.get", "glossary-term"),
  op("glossary-term.create", "glossary-term"),
  op("graph.counts", "graph-operations"),
];
const WIDGETS = Object.entries({
  "ui.button": ButtonPlugin,
  "ui.card": CardPlugin,
  "ui.badge": BadgePlugin,
  "ui.input": InputPlugin,
  "ui.icon": IconPlugin,
  "nav.sidebar": SidebarPlugin,
  "ui.navigation": NavigationUi,
  "ui.navigation-heading": NavigationUi,
  "ui.project-navigation": NavigationUi,
  "ui.sheet": SheetPlugin,
  "ui.dropdown-menu": DropdownMenuPlugin,
  "ui.tooltip": TooltipPlugin,
  "ui.page-header": PageHeaderPlugin,
  "ui.skeleton": SkeletonPlugin,
  "ui.page-loading": SkeletonPlugin,
  "ui.form": FormPlugin,
  "ui.field-label": FormPlugin,
  "ui.textarea": TextareaPlugin,
  "ui.alert": AlertPlugin,
  "ui.collection-page": CollectionPagePlugin,
  "ui.collection-tools": CollectionTools,
  "ui.collection-actions": CollectionActions,
  "ui.collection-message": CollectionMessage,
  "ui.type-catalog": TypeCatalogPlugin,
  "page.catalog": CatalogView,
});
const REPLIES: Readonly<Record<string, unknown>> = {
  "graph.counts": { "task.list": 18, "glossary-term.list": 5 },
  "glossary-term.schema": {
    fields: ["identifier", "name", "definition", "status"],
    key: ["identifier"],
    titleField: "name",
    summaryField: "definition",
    fieldRules: {
      identifier: { type: "text" },
      name: { type: "text" },
      definition: { type: "text" },
      status: { type: "value-set-value", values: ["active", "deprecated"] },
    },
    relations: { out: ["defines"] },
  },
  "task.schema": {
    fields: ["title", "status"],
    fieldRules: { status: { type: "enum" } },
    relations: { out: ["blocks"] },
  },
  "glossary-term.list": {
    items: [{ id: "t1", identifier: "T-001", name: "Entity", definition: "Core", status: "active" }],
    total: 1,
  },
  "glossary-term.get": { outgoing: [], incoming: [] },
};

function makeI18n(initial: "ru" | "en"): Localization {
  let lang: string = initial;
  const listeners = new Set<() => void>();
  const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));
  return {
    language: () => lang,
    languages: () => ["ru", "en"],
    select: (code) => {
      lang = code;
      for (const l of listeners) l();
    },
    subscribe,
    translate: (_ns, dicts, key, vals) =>
      (dicts[lang]?.[key] ?? dicts.en?.[key] ?? key).replace(/{{\s*([\w-]+)\s*}}/g, (m, k: string) =>
        vals && Object.hasOwn(vals, k) ? String(vals[k]) : m,
      ),
  };
}

function collectPages(): readonly UiPageDefinition[] {
  return [createCatalog(), createSettings()].flatMap((plugin) => {
    let rows: readonly { slot: string; page?: UiPageDefinition }[] = [];
    void plugin.setup({
      provide: (_t: unknown, v: unknown) => {
        rows = v as typeof rows;
      },
    } as never);
    return rows.flatMap((item) => (item.slot === "page" && item.page ? [item.page] : []));
  });
}

function makeSlots() {
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  return loadSlots([
    ...collectPages().map((page, i) => ({
      slot: "page" as const,
      version: "1.0.0",
      url: `/p${String(i)}.js`,
      pageId: page.id,
      page,
    })),
    ...WIDGETS.map(([componentId, render], i) => ({ ...react, url: `/c${String(i)}.js`, componentId, render })),
  ]);
}

const assertCleanI18n = (s: string) => {
  assert.doesNotMatch(
    s,
    /\b(all-areas|open-glossary|about-type|tab-personal|tab-admin|catalog-add-soon|loading-relations)\b/,
  );
  assert.doesNotMatch(s, /\{\{[^}]+\}\}/);
};

async function mountSystemPage(id: string, route: readonly string[], lang: "ru" | "en") {
  installLocalization(makeI18n(lang));
  const slots = makeSlots();
  const invoke = (name: string) => Promise.resolve(REPLIES[name] ?? {});
  const extra = { route, pages: translateNavPages(slots.navPages), reload: () => undefined };
  const ctx = buildRootContext(slots, id, { operations: OPS, signal: new AbortController().signal }, invoke, extra);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await SharedReact.act(async () => {
    const view = SharedReact.createElement(slots.component(id), { context: ctx });
    root.render(SharedReact.createElement(UiRuntimeContext.Provider, { value: ctx }, view));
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

void test("catalog renders live data in RU and EN", async () => {
  for (const [id, route, lang, expectText] of [
    ["page.catalog", ["catalog"], "ru", "Каталог сущностей"],
    ["page.catalog", ["catalog"], "en", "Entity catalog"],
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

void test("sidebar links catalog and settings without automations", async () => {
  const nav = await mountSystemPage("nav.sidebar", ["catalog"], "ru");
  try {
    const hrefs = [...nav.host.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    assert.ok(hrefs.includes("#catalog") && hrefs.includes("#settings"));
    assert.equal(hrefs.includes("#automations"), false);
  } finally {
    await nav.stop();
  }
});
