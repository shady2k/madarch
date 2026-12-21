import "../plugins/renderer/mermaid/src/dom-init.ts";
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
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import SkeletonPlugin from "../plugins/ui/skeleton/src/browser.tsx";
import { createThemeDefault } from "../plugins/ui/theme-default/src/index.ts";
import CatalogView from "../plugins/view/catalog/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = __modules["react-dom/client"] as {
  readonly createRoot: (el: Element) => { render(node: unknown): void; unmount(): void };
};

const op = (name: string, owner: string, label?: string): OperationDescriptor => ({
  name,
  owner,
  description: name,
  ...(label ? { collection: { space: "Entities", label, columns: ["title"] } } : {}),
});
const OPS: readonly OperationDescriptor[] = [
  op("task.list", "task", "Tasks"),
  op("task.schema", "task"),
  op("glossary-term.list", "glossary-term", "Glossary"),
  op("glossary-term.schema", "glossary-term"),
  op("graph.counts", "graph-operations"),
];
const WIDGETS = Object.entries({
  "ui.button": ButtonPlugin,
  "ui.badge": BadgePlugin,
  "ui.input": InputPlugin,
  "ui.icon": IconPlugin,
  "ui.page-header": PageHeaderPlugin,
  "ui.skeleton": SkeletonPlugin,
  "view.catalog": CatalogView,
});
const REPLIES: Readonly<Record<string, unknown>> = {
  "graph.counts": { "task.list": 18, "glossary-term.list": 5 },
  "glossary-term.schema": { fields: ["identifier", "ambiguous", "name"], relations: { out: ["defines"] } },
  "task.schema": { fields: ["title", "status"], relations: { out: ["blocks"] } },
};
const makeI18n = (lang: "en" | "ru"): Localization => ({
  language: () => lang,
  languages: () => ["ru", "en"],
  select: () => undefined,
  subscribe: () => () => undefined,
  translate: (_ns, dicts, key, vals) =>
    (dicts[lang]?.[key] ?? key).replace(/{{\s*([\w-]+)\s*}}/g, (m, k: string) =>
      vals && Object.hasOwn(vals, k) ? String(vals[k]) : m,
    ),
});

function stubDesktopMatchMedia(): () => void {
  const prev = window.matchMedia;
  window.matchMedia = (media: string) =>
    ({
      matches: media.includes("901px"),
      media,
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

async function mountDesktopCatalog(lang: "en" | "ru" = "en") {
  const restore = stubDesktopMatchMedia();
  installLocalization(makeI18n(lang));
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  const slots = loadSlots(
    WIDGETS.map(([componentId, render], i) => ({ ...react, url: `/c${String(i)}.js`, componentId, render })),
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
    const view = SharedReact.createElement(slots.component("view.catalog"), { context: ctx });
    root.render(SharedReact.createElement(UiRuntimeContext.Provider, { value: ctx }, view));
    await new Promise((r) => setTimeout(r, 15));
  });
  return {
    host,
    async stop() {
      await SharedReact.act(() => {
        root.unmount();
      });
      host.remove();
      installLocalization(undefined);
      restore();
    },
  };
}

void test("theme compiler emits comma-based catalog grids and action color utilities", async () => {
  let themeMod: UiModule | undefined;
  void createThemeDefault().setup({
    provide: (_t: unknown, v: unknown) => {
      themeMod = Array.isArray(v) ? (v[0] as UiModule) : (v as UiModule);
    },
  } as never);
  assert.ok(themeMod);
  const sources = [
    "plugins/view/catalog/src/browser.tsx",
    "plugins/view/catalog/src/parts.tsx",
    "plugins/view/catalog/src/list-parts.tsx",
    "plugins/view/catalog/src/entry-row.tsx",
    "plugins/ui/button/src/browser.tsx",
    "plugins/ui/tabs/src/tab-item.tsx",
  ].map((file) => readFileSync(file, "utf8"));
  const provider = createThemeCssProvider(
    () => (themeMod ? [themeMod] : []),
    () => Promise.resolve(sources),
  );
  const css = await (await provider()).text();
  assert.match(css, /grid-template-columns:\s*minmax\(0,\s*1\.55fr\)\s+minmax\(340px,\s*1fr\)/);
  assert.match(css, /grid-template-columns:\s*175px\s+minmax\(0,\s*1fr\)/);
  assert.match(css, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto/);
  assert.match(css, /\.text-action-ink\s*\{\s*color:\s*var\(--action-ink\)/);
  assert.match(css, /\.bg-action-bg\s*\{\s*background-color:\s*var\(--action-bg\)/);
  assert.match(css, /padding-inline:\s*7px/);
});

void test("catalog rows keep grid alignment and action links render through ui.button", async () => {
  const desktop = await mountDesktopCatalog();
  try {
    const row = desktop.host.querySelector<HTMLButtonElement>("button[aria-current='true']");
    assert.ok(row);
    const tokens = new Set(row.className.split(/\s+/));
    assert.ok(tokens.has("grid") && tokens.has("text-left"));
    assert.equal(tokens.has("inline-flex"), false);
    assert.equal(tokens.has("justify-center"), false);
    const openLink = desktop.host.querySelector<HTMLAnchorElement>('a.ui-button[href="#glossary"]');
    assert.ok(openLink);
    assert.ok(openLink.className.includes("bg-action-bg") && openLink.className.includes("text-action-ink"));
    assert.ok(openLink.className.includes("focus-visible:ring-2"));
    const settingsLink = desktop.host.querySelector<HTMLAnchorElement>('a.ui-button[href="#settings"]');
    assert.ok(settingsLink);
    assert.ok(settingsLink.className.includes("focus-visible:ring-2"));
  } finally {
    await desktop.stop();
  }
});

void test("catalog area rows align label left/count right and localize field and relation keys", async () => {
  for (const [lang, expected] of [
    ["en", ["Key", "Do not confuse with", "Defines"]],
    ["ru", ["Ключ", "Не путать с", "Определяет"]],
  ] as const) {
    const desktop = await mountDesktopCatalog(lang);
    try {
      const areaBtn = desktop.host.querySelector<HTMLButtonElement>("ul button[aria-pressed='true']");
      assert.ok(areaBtn);
      const areaTokens = new Set(areaBtn.className.split(/\s+/));
      assert.ok(areaTokens.has("grid") && areaTokens.has("grid-cols-[minmax(0,1fr)_auto]"));
      assert.equal(areaTokens.has("inline-flex"), false);
      assert.equal(areaTokens.has("justify-center"), false);
      const preview = desktop.host.querySelector(".cat-preview")?.textContent ?? "";
      for (const label of expected) assert.ok(preview.includes(label), `${lang}: missing ${label}`);
      for (const raw of ["identifier", "ambiguous", "defines"]) {
        assert.equal(preview.includes(raw), false, `${lang}: raw key leaked: ${raw}`);
      }
    } finally {
      await desktop.stop();
    }
  }
});
