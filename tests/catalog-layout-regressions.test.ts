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
import SkeletonPlugin from "../plugins/ui/skeleton/src/browser.tsx";
import { createThemeDefault } from "../plugins/ui/theme-default/src/index.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import CatalogView from "../plugins/view/catalog/src/browser.tsx";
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
];
const catalogProps = { catalog: PRODUCT_MANAGEMENT_PRESET.views.catalog };
const WIDGETS = Object.entries({
  "ui.button": ButtonPlugin,
  "ui.card": CardPlugin,
  "ui.badge": BadgePlugin,
  "ui.input": InputPlugin,
  "ui.icon": IconPlugin,
  "ui.page-header": PageHeaderPlugin,
  "ui.sheet": SheetPlugin,
  "ui.skeleton": SkeletonPlugin,
  "view.catalog": CatalogView,
});
const REPLIES: Readonly<Record<string, unknown>> = {
  "graph.counts": { "task.list": 18, "glossary-term.list": 5 },
  "glossary-term.schema": { fields: ["identifier", "ambiguous", "name"], relations: { out: ["defines"] } },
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
    "view.catalog",
    { operations: OPS, signal: new AbortController().signal },
    (name) => Promise.resolve(REPLIES[name] ?? {}),
    { route: ["catalog"], pages: [], reload: () => undefined },
  );
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await SharedReact.act(async () => {
    const view = SharedReact.createElement(slots.component("view.catalog"), { context: ctx, ...catalogProps });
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
void test("theme compiler emits single-column catalog grids without permanent detail split", async () => {
  let themeMod: UiModule | undefined;
  void createThemeDefault().setup({
    provide: (_t: unknown, v: unknown) => {
      themeMod = Array.isArray(v) ? (v[0] as UiModule) : (v as UiModule);
    },
  } as never);
  assert.ok(themeMod);
  const files = [
    ...["browser", "parts", "list-parts", "entry-row"].map((n) => `plugins/view/catalog/src/${n}.tsx`),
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
  assert.match(css, /grid-template-columns:\s*16px\s+minmax\(136px,\s*auto\)\s+minmax\(0,\s*1fr\)\s+auto/);
  assert.match(css, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto/);
  assert.match(css, /\.text-action-ink\s*\{\s*color:\s*var\(--action-ink\)/);
  assert.match(css, /\.bg-action-bg\s*\{\s*background-color:\s*var\(--action-bg\)/);
  assert.match(css, /padding-inline:\s*7px/);
});
function assertDetailSheet(lang: "en" | "ru", expected: readonly string[]): void {
  const preview = document.querySelector(".cat-preview");
  assert.ok(preview);
  const openLink = preview.querySelector<HTMLAnchorElement>('a.ui-button[href="#glossary"]');
  assert.ok(openLink?.className.includes("bg-action-bg") && openLink.className.includes("text-action-ink"));
  for (const label of expected) assert.ok(preview.textContent.includes(label), `${lang}: missing ${label}`);
  for (const raw of ["identifier", "ambiguous", "defines"]) {
    assert.equal(preview.textContent.includes(raw), false, `${lang}: raw key leaked: ${raw}`);
  }
}
async function verifyLocale(lang: "en" | "ru", texts: readonly [string, string, string], expected: readonly string[]) {
  sessionStorage.clear();
  const view = await mountCatalog(lang);
  try {
    assert.equal(document.querySelector(".cat-preview"), null);
    const areaBtn = view.host.querySelector<HTMLButtonElement>('[data-testid="catalog-area-requirements"] button');
    assert.ok(areaBtn?.textContent.includes(texts[0]));
    await SharedReact.act(() => {
      areaBtn?.click();
    });
    const row = view.host.querySelector('[data-testid="catalog-row-glossary-term"]');
    assert.ok(row?.querySelector('a.ui-button[href="#glossary"]')?.textContent.includes(texts[1]));
    const inspectBtn = [...(row?.querySelectorAll("button") ?? [])].find((b) => b.textContent === texts[2]);
    assert.ok(inspectBtn);
    await SharedReact.act(() => {
      inspectBtn.click();
    });
    assertDetailSheet(lang, expected);
  } finally {
    await view.stop();
    sessionStorage.clear();
    location.hash = "";
  }
}
void test("catalog shows separate counts, direct link, About type sheet, and localized labels", async () => {
  await verifyLocale(
    "en",
    ["1 type · 5 records", "Open 5 records", "About type"],
    ["Key", "Do not confuse with", "Defines"],
  );
  await verifyLocale("ru", ["1 тип · 5 записей", "Открыть 5 записей", "О типе"], ["Ключ", "Не путать с", "Определяет"]);
});
async function pickAreaAndSearch(host: Element): Promise<void> {
  const toggle = host.querySelector<HTMLButtonElement>('[data-testid="catalog-area-toggle"]');
  const menu = host.querySelector<HTMLUListElement>('[data-testid="catalog-area-menu"]');
  assert.ok(toggle && menu && !toggle.parentElement?.className.includes("min-[1180px]:hidden"));
  assert.equal(menu.classList.contains("hidden"), true);
  await SharedReact.act(() => {
    toggle.click();
  });
  assert.equal(menu.classList.contains("hidden"), false);
  const areaBtn = [...menu.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((b) =>
    b.textContent.startsWith("Задачи"),
  );
  assert.ok(areaBtn && areaBtn.className.includes("grid-cols-[minmax(0,1fr)_auto]"));
  await SharedReact.act(() => {
    areaBtn.click();
  });
  assert.equal(menu.classList.contains("hidden"), true);
  const input = host.querySelector<HTMLInputElement>('input[type="search"]');
  assert.ok(input);
  await SharedReact.act(() => {
    input.value = "статус";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}
void test("catalog area rows align label left/count right and persist search and filter on return", async () => {
  sessionStorage.clear();
  const first = await mountCatalog("ru", "#catalog");
  try {
    await pickAreaAndSearch(first.host);
  } finally {
    await first.stop();
  }
  const returned = await mountCatalog("ru", "#catalog");
  try {
    assert.equal(returned.host.querySelector<HTMLInputElement>('input[type="search"]')?.value, "статус");
    assert.ok(returned.host.querySelector('ul button[aria-pressed="true"]')?.textContent.startsWith("Задачи"));
    assert.ok(returned.host.querySelector('[data-testid="catalog-row-task"]'));
  } finally {
    await returned.stop();
    sessionStorage.clear();
    location.hash = "";
  }
});
