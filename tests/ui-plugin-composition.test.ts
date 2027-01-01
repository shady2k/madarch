import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { graphRow } from "../packages/contracts/graph/src/index.ts";
import "./dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiInputProps, UiReactComponent, UiReactComponentProps } from "../packages/contracts/ui/src/index.ts";
import { boot } from "../plugins/interface/web/src/browser.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { uiAssets } from "../plugins/interface/web/src/ui-assets.ts";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import ChoiceMenuPlugin from "../plugins/ui/choice-menu/src/browser.tsx";
import LanguageSwitcher from "../plugins/ui/language-switcher/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import ShellPlugin from "../plugins/ui/shell/src/browser.tsx";
import SearchPlugin from "../plugins/ui/search/src/browser.tsx";
import SpaceSwitcherPlugin from "../plugins/ui/space-switcher/src/browser.tsx";
import SidebarPlugin from "../plugins/nav/sidebar/src/browser.tsx";
import NavigationUi from "../plugins/ui/navigation/src/browser.tsx";
import { createThemeDefault, themeDefaultUi } from "../plugins/ui/theme-default/src/index.ts";
import { SharedReact, startWebServer } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const entities = defineEntityTestOperation("fixture.entities", graphRow);

const OPS: OperationDescriptor[] = [
  {
    name: entities.name,
    owner: "fixture",
    description: "Entities",
    collection: { space: "Core", label: "Entities", columns: ["title"] },
  },
  {
    name: "fixture.docs",
    owner: "fixture",
    description: "Docs",
    collection: { space: "Docs", label: "Guides", columns: ["title"] },
  },
];

const invoke = (op: string) =>
  Promise.resolve(
    op === entities.name
      ? { items: [{ id: "e1", title: "Alpha Service", summary: "Core service" }] }
      : { items: [{ id: "d1", title: "Getting Started", summary: "Guide" }] },
  );

const ReplacementInput: UiReactComponent = ({ context, props }: UiReactComponentProps) => {
  const raw = (props ?? context.props ?? {}) as UiInputProps;
  const { shellSearch: _ss, ref, ...rest } = raw;
  void _ss;
  return SharedReact.createElement("input", {
    ref,
    "data-input-provider": "replacement",
    type: raw.type ?? "text",
    ...rest,
  });
};

function createShellSlots(inputImpl: UiReactComponent, sheetImpl: UiReactComponent = SheetPlugin as UiReactComponent) {
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  return loadSlots([
    { ...react, url: "/ui/0.js", componentId: "ui.shell", render: ShellPlugin },
    { ...react, url: "/ui/1.js", componentId: "ui.button", render: ButtonPlugin },
    { ...react, url: "/ui/2.js", componentId: "ui.badge", render: BadgePlugin },
    { ...react, url: "/ui/3.js", componentId: "ui.input", render: inputImpl },
    { ...react, url: "/ui/4.js", componentId: "ui.icon", render: IconPlugin },
    { ...react, url: "/ui/5.js", componentId: "ui.search", render: SearchPlugin },
    { ...react, url: "/ui/6.js", componentId: "ui.space-switcher", render: SpaceSwitcherPlugin },
    { ...react, url: "/ui/7.js", componentId: "nav.sidebar", render: SidebarPlugin },
    { ...react, url: "/ui/navigation.js", componentId: "ui.navigation", render: NavigationUi },
    { ...react, url: "/ui/navigation-heading.js", componentId: "ui.navigation-heading", render: NavigationUi },
    { ...react, url: "/ui/project-navigation.js", componentId: "ui.project-navigation", render: NavigationUi },
    { ...react, url: "/ui/8.js", componentId: "ui.sheet", render: sheetImpl },
    { ...react, url: "/ui/9.js", componentId: "ui.language-switcher", render: LanguageSwitcher },
    { ...react, url: "/ui/10.js", componentId: "ui.choice-menu", render: ChoiceMenuPlugin },
  ]);
}

void test("swapping only ui.input replaces search input inside ui.shell without editing search, shell, or web", async () => {
  await bootLocalization({});
  const signal = new AbortController().signal;
  const slotsA = createShellSlots(InputPlugin as UiReactComponent);
  const slotsB = createShellSlots(ReplacementInput);
  let elA: HTMLElement | undefined;
  let elB: HTMLElement | undefined;
  await SharedReact.act(async () => {
    elA = await slotsA.renderComponent({ componentId: "ui.shell", instanceId: "shell-a" }, OPS, invoke, signal);
    elB = await slotsB.renderComponent({ componentId: "ui.shell", instanceId: "shell-b" }, OPS, invoke, signal);
  });
  assert.ok(elA && elB);
  const inputA = elA.querySelector<HTMLInputElement>("header.shell-toolbar input[data-testid='top-search']");
  const inputB = elB.querySelector<HTMLInputElement>("header.shell-toolbar input[data-testid='top-search']");
  assert.ok(inputA && inputB);
  assert.equal(inputA.dataset.inputProvider, undefined);
  assert.equal(inputB.dataset.inputProvider, "replacement");
  assert.ok(elA.querySelector("header.shell-toolbar [data-testid='language-switcher']"));
});

void test("duplicate componentId throws a diagnosable error before deduplication", () => {
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  assert.throws(
    () =>
      loadSlots([
        { ...react, url: "/ui/0.js", componentId: "ui.input", render: InputPlugin as UiReactComponent },
        { ...react, url: "/ui/1.js", componentId: "ui.input", render: ReplacementInput },
      ]),
    /Duplicate UI componentId: ui\.input/,
  );
  const assets = uiAssets(() => [
    { slot: "component", version: "1.0.0", componentId: "ui.input", entry: "/a.tsx", framework: "react" },
    { slot: "component", version: "1.0.0", componentId: "ui.input", entry: "/b.tsx", framework: "react" },
  ]);
  assert.throws(() => assets.list(), /Duplicate UI componentId: ui\.input/);
});

void test("missing root shell fails closed without rendering a second HTML shell", () => {
  document.body.innerHTML = `<div id="app"></div>`;
  try {
    boot([], "ui.shell");
    const app = document.querySelector("#app");
    assert.ok(app);
    assert.match(app.textContent, /Interface unavailable/);
    assert.equal(app.querySelector("aside"), null);
    assert.equal(app.querySelector("nav"), null);
  } finally {
    document.body.replaceChildren();
  }
});

void test("theme-default serves local woff2 fonts via existing /ui/theme/ route with 200", async () => {
  const port = 17931;
  const server = startWebServer(port, createThemeDefault(), themeDefaultUi);
  try {
    await server.start();
    const base = `http://127.0.0.1:${String(port)}`;
    const css = await (await fetch(`${base}/web.css`)).text();
    assert.match(
      css,
      /--font-sans:\s*-apple-system,\s*BlinkMacSystemFont,\s*"Segoe UI",\s*Inter,\s*ui-sans-serif,\s*system-ui,\s*sans-serif;/,
    );
    assert.doesNotMatch(css, /url\("\/ui\/theme\/GeistVariable/);
    assert.doesNotMatch(css, /SF[\s-]?Pro/i);
    assert.match(css, /url\("\/ui\/theme\/GeistMonoVariable\.woff2"\)/);
    assert.doesNotMatch(css, /--font-serif|Source\s*Serif/i);
    assert.doesNotMatch(css, /\bmain h2\s*\{/);
    assert.match(css, /\.shell-search \.shell-field\s*\{\s*display:\s*none;/);
    assert.doesNotMatch(css, /\.shell-search \.shell-search-input\s*\{\s*display:\s*none;/);
    assert.equal((await fetch(`${base}/ui/theme/GeistVariable.woff2`)).status, 404);
    assert.equal((await fetch(`${base}/ui/theme/GeistVariable-Italic.woff2`)).status, 404);
    const monoRes = await fetch(`${base}/ui/theme/GeistMonoVariable.woff2`);
    assert.equal(monoRes.status, 200);
    assert.match(monoRes.headers.get("content-type") ?? "", /font\/woff2/);
    assert.equal((await fetch(`${base}/ui/theme/SourceSerif4Variable-Roman.woff2`)).status, 404);
    assert.equal((await fetch(`${base}/ui/theme/SourceSerif4Variable-Italic.woff2`)).status, 404);
    assert.equal((await fetch(`${base}/ui/theme/../index.ts`)).status, 404);
  } finally {
    await server.stop().catch(() => {});
  }
});
