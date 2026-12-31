import PageLoadingPlugin from "../plugins/ui/page-loading/src/browser.tsx";
import CollectionView from "../plugins/ui/collection-view/src/browser.tsx";
import TableView from "../plugins/ui/table/src/browser.tsx";
import "./dom.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { installLocalization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiModule } from "../packages/contracts/ui/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { createThemeCssProvider } from "../plugins/interface/web/src/theme-assets.ts";
import { buildRootContext } from "../plugins/interface/web/src/workspace-node-hooks.ts";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import { createThemeDefault } from "../plugins/ui/theme-default/src/index.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import PluginDirectory from "../plugins/ui/plugin-directory/src/browser.tsx";
import PluginSwitch from "../plugins/ui/plugin-switch/src/browser.tsx";
import DefinitionList from "../plugins/ui/definition-list/src/browser.tsx";
import ReadingLayout from "../plugins/ui/reading-layout/src/browser.tsx";
import RelationRail from "../plugins/ui/relation-rail/src/browser.tsx";
import TypeAuthoringGuide from "../plugins/ui/type-authoring-guide/src/browser.tsx";
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import Tooltip from "../plugins/ui/tooltip/src/browser.tsx";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import CatalogView from "../plugins/page/catalog/src/browser.tsx";
import CollectionPagePlugin from "../plugins/ui/collection-page/src/browser.tsx";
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
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = __modules["react-dom/client"] as {
  readonly createRoot: (el: Element) => { render(node: unknown): void; unmount(): void };
};

const loc = (o: string) =>
  Object.fromEntries(
    ["en", "ru"].map((l) => [
      l,
      JSON.parse(readFileSync(`plugins/entity/${o}/locales/${l}.json`, "utf8")) as Record<string, string>,
    ]),
  );
const op = (name: string, o: string, label?: string): OperationDescriptor => ({
  name,
  owner: o,
  description: name,
  ...(label
    ? { collection: { space: "Entities", label, columns: ["title"], schemaOperation: `${o}.schema`, locales: loc(o) } }
    : {}),
});
const OPS: readonly OperationDescriptor[] = [
  op("task.list", "task", "Tasks"),
  op("task.schema", "task"),
  op("glossary-term.list", "glossary-term", "Glossary"),
  op("glossary-term.schema", "glossary-term"),
  op("graph.counts", "graph-operations"),
  op("workspace.plugins", "workspace"),
  {
    ...op("fixture-query.list", "fixture-query"),
    collection: { space: "Internal", label: "Queries", columns: [] },
    entityKind: "fixture.query",
  },
  { ...op("fixture-query.rows", "fixture-query"), entityKind: "fixture.query", objectRole: "rows" },
];
const catalogProps = { catalog: PRODUCT_MANAGEMENT_PRESET.views.catalog };
const WIDGETS = Object.entries({
  "ui.button": ButtonPlugin,
  "ui.card": CardPlugin,
  "ui.collection-view": CollectionView,
  "ui.table": TableView,
  "ui.badge": BadgePlugin,
  "ui.input": InputPlugin,
  "ui.icon": IconPlugin,
  "ui.page-header": PageHeaderPlugin,
  "ui.sheet": SheetPlugin,
  "ui.page-loading": PageLoadingPlugin,
  "ui.plugin-directory": PluginDirectory,
  "ui.plugin-switch": PluginSwitch,
  "ui.tabs": TabsPlugin,
  "ui.definition-list": DefinitionList,
  "ui.reading-layout": ReadingLayout,
  "ui.relation-rail": RelationRail,
  "ui.type-authoring-guide": TypeAuthoringGuide,
  "ui.tooltip": Tooltip,
  "ui.alert": Alert,
  "ui.collection-page": CollectionPagePlugin,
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
});
const REPLIES: Readonly<Record<string, unknown>> = {
  "fixture-query.list": { items: [{ id: "glossary", sourceOperation: "glossary-term.list" }] },
  "workspace.plugins": {
    plugins: [
      {
        id: "fixture-query",
        category: "entities",
        title: "Queries",
        description: "Queries",
        enabled: true,
        catalogService: true,
      },
    ],
  },
  "graph.counts": { "task.list": 18, "glossary-term.list": 5 },
  "glossary-term.schema": {
    fields: ["identifier", "ambiguous", "name"],
    directedRelations: {
      outgoing: [{ from: "glossary-term", relation: "defines", to: "task" }],
    },
  },
  "task.schema": { fields: ["title", "status"], relations: { out: ["blocks"] } },
};
const translatePlural = (l: "en" | "ru", d: Readonly<Record<string, string>>, k: string, c: number) =>
  d[`${k}_${new Intl.PluralRules(l).select(c)}`] ?? d[`${k}_other`] ?? d[k] ?? k;
const makeI18n = (lang: "en" | "ru"): Localization => ({
  language: () => lang,
  languages: () => ["ru", "en"],
  select: () => undefined,
  subscribe: () => () => undefined,
  translate: (_ns, dicts, key, vals) => {
    const dict = dicts[lang] ?? {};
    const template =
      vals && typeof vals.count === "number" ? translatePlural(lang, dict, key, vals.count) : (dict[key] ?? key);
    return template.replace(/{{\s*([\w-]+)\s*}}/g, (m, k: string) =>
      vals && Object.hasOwn(vals, k) ? String(vals[k]) : m,
    );
  },
});
function wrappedInput(p: Parameters<typeof InputPlugin>[0]) {
  const { onChange, ...rest } = (p.props ?? {}) as Record<string, unknown>;
  const props = { ...rest, onInput: onChange } as NonNullable<Parameters<typeof InputPlugin>[0]["props"]>;
  return InputPlugin({ ...p, props });
}
async function mountCatalog(lang: "en" | "ru" = "en", hash = "#catalog") {
  location.hash = hash;
  installLocalization(makeI18n(lang));
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  const slots = loadSlots(
    WIDGETS.map(([componentId, r], i) => ({
      ...react,
      url: `/c${String(i)}.js`,
      componentId,
      render: componentId === "ui.input" ? wrappedInput : r,
    })),
  );
  const ctx = buildRootContext(
    slots,
    "page.catalog",
    { operations: OPS, signal: new AbortController().signal },
    (name) => Promise.resolve(REPLIES[name] ?? {}),
    { route: ["catalog"], pages: [], reload: () => undefined },
  );
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await SharedReact.act(async () => {
    const view = SharedReact.createElement(slots.component("page.catalog"), { context: ctx, ...catalogProps });
    root.render(SharedReact.createElement(UiRuntimeContext.Provider, { value: ctx }, view));
    await new Promise((r) => setTimeout(r, 15));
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
void test("theme compiler emits the responsive area column and no permanent detail split", async () => {
  let themeMod: UiModule | undefined;
  void createThemeDefault().setup({
    provide: (_t: unknown, v: unknown) => {
      themeMod = Array.isArray(v) ? (v[0] as UiModule) : (v as UiModule);
    },
  } as never);
  assert.ok(themeMod);
  const files = [
    ...["browser", "parts", "list-parts"].map((n) => `plugins/page/catalog/src/${n}.tsx`),
    "plugins/ui/collection-page/src/browser.tsx",
    "plugins/ui/type-catalog/src/browser.tsx",
    "plugins/ui/plugin-directory/src/browser.tsx",
    "plugins/ui/button/src/browser.tsx",
    "plugins/ui/button/src/styles.ts",
    "plugins/ui/tabs/src/tab-item.tsx",
  ];
  const provider = createThemeCssProvider(
    () => (themeMod ? [themeMod] : []),
    () => Promise.resolve(files.map((file) => readFileSync(file, "utf8"))),
  );
  const css = await (await provider()).text();
  assert.doesNotMatch(css, /grid-template-columns:\s*minmax\(0,\s*1\.55fr\)\s+minmax\(340px,\s*1fr\)/);
  assert.doesNotMatch(css, /grid-template-columns:\s*175px\s+minmax\(0,\s*1fr\)/);
  assert.match(css, /grid-template-columns:\s*168px\s+minmax\(0,\s*1fr\)/);
  assert.match(
    css,
    /grid-template-columns:\s*minmax\(7rem,\s*11rem\)\s+minmax\(0,\s*1fr\)\s+4\.5rem\s+2rem\s+2\.75rem/,
  );
  assert.match(css, /\.text-action-ink\s*\{\s*color:\s*var\(--action-ink\)/);
  assert.match(css, /\.bg-action-bg\s*\{\s*background-color:\s*var\(--action-bg\)/);
  assert.match(css, /padding-inline:\s*7px/);
});
function assertTypePage(lang: "en" | "ru", expected: readonly string[], openHref?: string): void {
  const preview = document.querySelector<HTMLElement>('[data-testid="catalog-type-page"]');
  assert.ok(preview);
  assert.equal(document.querySelector('[role="dialog"]'), null);
  assert.equal(preview.querySelector('[data-testid="open-records"]'), null);
  const openLink = preview.querySelector<HTMLAnchorElement>('[data-testid="type-page-tabs-records"]');
  if (openHref) {
    assert.ok(openLink);
    assert.equal(openLink.getAttribute("href"), openHref);
  } else {
    assert.equal(openLink, null);
  }
  for (const label of expected) assert.ok(preview.textContent.includes(label), `${lang}: missing ${label}`);
  const localizedFields = preview.querySelector('[data-testid="catalog-fields"]');
  assert.equal(localizedFields?.querySelector(".field-heading-key") ?? null, null);
  for (const raw of ["identifier", "ambiguous", "defines"]) {
    assert.equal(localizedFields?.textContent.includes(raw) ?? false, false, `${lang}: raw key leaked: ${raw}`);
  }
}
async function assertInitialCatalog(lang: "en" | "ru", texts: readonly [string, string]) {
  const view = await mountCatalog(lang);
  try {
    assert.equal(document.querySelector(".cat-preview"), null);
    assert.equal(view.host.querySelector('[data-testid="catalog-row-fixture-query"]'), null);
    assert.equal(view.host.querySelector('[data-testid="catalog-service"], [role="switch"]'), null);
    const tabs = [...view.host.querySelectorAll('[data-testid^="catalog-status-"]')];
    assert.equal(tabs.length, 3);
    assert.equal(view.host.querySelector('[data-icon="info"]'), null);
    const row = view.host.querySelector('[data-testid="catalog-row-glossary-term"]');
    assert.ok(row);
    assert.match(view.host.querySelector('[data-testid="catalog-summary"]')?.textContent ?? "", /23/);
    const titleButton = row.querySelector<HTMLButtonElement>("button.ui-button");
    assert.ok(titleButton, "routed active type must keep a clickable title for details");
    assert.equal(titleButton.className.includes("no-underline"), true);
    const countLink = row.querySelector('a.ui-button[href="#object/fixture.query/glossary"]');
    assert.ok(countLink);
    assert.equal(countLink.textContent, texts[0]);
    assert.equal(countLink.className.includes("no-underline"), true);
    const unrouted = view.host.querySelector('[data-testid="catalog-row-task"]');
    assert.ok(unrouted);
    assert.equal(unrouted.querySelector('[data-icon="info"]'), null);
    assert.match(unrouted.textContent, /18/);
    const unroutedTitle = unrouted.querySelector<HTMLButtonElement>("button.ui-button");
    assert.ok(unroutedTitle, "unrouted active type must keep a clickable title for details");
    assert.equal(unroutedTitle.className.includes("no-underline"), true);
    await SharedReact.act(() => {
      unroutedTitle.click();
    });
    assertTypePage(lang, [], undefined);
    assert.equal(document.querySelector('.cat-preview [data-testid="open-records"]'), null);
  } finally {
    await view.stop();
    sessionStorage.clear();
    location.hash = "";
  }
}

async function assertReloadedCatalog(lang: "en" | "ru", expected: readonly string[]) {
  const view = await mountCatalog(lang);
  try {
    const titleButton = view.host.querySelector<HTMLButtonElement>(
      '[data-testid="catalog-row-glossary-term"] button.ui-button',
    );
    assert.ok(titleButton, "catalog row title must open type details");
    await SharedReact.act(() => {
      titleButton.click();
    });
    assertTypePage(lang, expected, "#object/fixture.query/glossary");
  } finally {
    await view.stop();
    sessionStorage.clear();
    location.hash = "";
  }
}

async function verifyLocale(lang: "en" | "ru", texts: readonly [string, string], expected: readonly string[]) {
  sessionStorage.clear();
  await assertInitialCatalog(lang, texts);
  await assertReloadedCatalog(lang, expected);
}
void test("catalog shows separate counts, direct link, full type page, and localized labels", async () => {
  await verifyLocale("en", ["5", "About "], ["Key", "Do not confuse with", "Defines"]);
  await verifyLocale("ru", ["5", "О типе:"], ["Ключ", "Не путать с", "Определяет"]);
});
function clickCatalogControl(host: Element, id: string, suffix = "") {
  const control = host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]${suffix}`);
  assert.ok(control);
  control.click();
  return control;
}

function setCatalogSearch(host: Element, query: string): void {
  const input = host.querySelector<HTMLInputElement>('input[type="search"]');
  assert.ok(input);
  input.value = query;
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
}

void test("catalog restores search, area and open selector, then clears legacy storage on reset", async () => {
  const key = "madarch.catalog.state";
  sessionStorage.setItem(key, JSON.stringify({ expanded: ["tasks"] }));
  const first = await mountCatalog("ru");
  try {
    await SharedReact.act(() => {
      const area = clickCatalogControl(first.host, "catalog-area-tasks", " button");
      assert.match(area.className, /grid-cols-/);
      setCatalogSearch(first.host, "статус");
      clickCatalogControl(first.host, "catalog-area-toggle");
    });
  } finally {
    await first.stop();
  }
  const returned = await mountCatalog("ru");
  try {
    const { host } = returned;
    assert.equal(host.querySelector<HTMLInputElement>('input[type="search"]')?.value, "статус");
    assert.ok(host.querySelector('ul button[aria-pressed="true"]')?.textContent.startsWith("Задачи"));
    assert.ok(host.querySelector('[data-testid="catalog-row-task"]'));
    assert.equal(host.querySelector('[data-testid="catalog-area-toggle"]')?.getAttribute("aria-expanded"), "true");
    await SharedReact.act(() => {
      setCatalogSearch(host, "");
      clickCatalogControl(host, "catalog-area-all", " button");
    });
    assert.equal(sessionStorage.getItem(key), null);
    assert.equal(location.hash, "#catalog");
  } finally {
    await returned.stop();
    sessionStorage.clear();
    location.hash = "";
  }
});
