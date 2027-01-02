import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runUiKitReuse } from "../gates/ui-kit-reuse.ts";

const HOME = "plugins/page/home/src/browser.tsx";
const NAV = "plugins/nav/sidebar/src/browser.tsx";
const THEME = "plugins/ui/theme-default/src/styles/index.css";
const CARD = "plugins/ui/card/src/browser.tsx";
const ORPHAN = "plugins/ui/orphan/src/index.ts";
const PROVIDER = 'const widget = { slot: "component", componentId: "ui.orphan" };';

function rules(files: Record<string, string>): string[] {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ui-kit-"));
  try {
    for (const [file, source] of Object.entries(files)) {
      const target = path.join(root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, source);
    }
    return runUiKitReuse(root).map((item) => item.rule);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const cases = [
  [
    "card via const",
    "no-handrolled-card",
    HOME,
    'const CLS = "record-section rounded-[var(--radius-card)]"; <section className={CLS} />;',
  ],
  [
    "onboarding card via CARD_CLS",
    "no-handrolled-card",
    "plugins/page/onboarding/src/cards.tsx",
    'const CARD_CLS = "rounded-[var(--radius-card)] border bg-[var(--surface-card)]"; <section className={CARD_CLS} />;',
  ],
  [
    "create form shell",
    "no-handrolled-card",
    "plugins/page/collection/src/create-form.tsx",
    '<section className="record-section rounded-[var(--radius-card)]"><ChoiceMenu label="Space" /></section>;',
  ],
  [
    "relation form shell",
    "no-handrolled-card",
    "plugins/page/object-page/src/relation-add-form.tsx",
    '<article className="border bg-[var(--surface-card)]"><ChoiceMenu label="Relation" /></article>;',
  ],
  [
    "card via literal",
    "no-handrolled-card",
    "plugins/page/object-page/src/browser.tsx",
    '<section className="record-section border bg-panel" />;',
  ],
  ["card via utilities", "no-handrolled-card", HOME, '<div className="rounded-lg border border-line bg-panel" />;'],
  [
    "space menu alias",
    "no-handrolled-widget",
    NAV,
    'import { ChoiceMenu as Menu } from "@madarch/ui-primitives"; <Menu label="Space" />;',
  ],
  ["breadcrumbs", "no-handrolled-widget", HOME, '<nav aria-label="Breadcrumbs" />;'],
  ["tabs", "no-handrolled-widget", HOME, '<div role="tablist" />;'],
  ["sidebar", "no-handrolled-widget", HOME, '<aside className="custom-sidebar" />;'],
  ["missing legacy selector", "no-dead-css-class", HOME, '<section className="record-section" />;'],
  [
    "missing selector in template",
    "no-dead-css-class",
    HOME,
    'const marker = "ui-stale"; <div className={`flex ${marker}`} />;',
  ],
  ["orphan provider", "ui-plugin-registry", ORPHAN, PROVIDER],
  [
    "mandatory component",
    "ui-plugin-registry",
    "plugins/ui/card/src/index.ts",
    'const card = { slot: "component", componentId: "ui.card" };',
  ],
] as const;

for (const [name, rule, file, source] of cases) {
  test(`rejects ${name}`, () => {
    expect(rules({ [file]: source })).toContain(`ui-arch/${rule}`);
  });
}

test("counts consumer nodes and render calls for required components", () => {
  expect(
    rules({
      "plugins/ui/card/src/index.ts": 'const card = { slot: "component", componentId: "ui.card" };',
      "plugins/ui/space-switcher/src/index.ts":
        'const space = { slot: "component", componentId: "ui.space-switcher" };',
      [HOME]: 'renderComponent({ componentId: "ui.card" });',
      [NAV]: 'const switcher = "ui.space-switcher"; const node = { componentId: switcher, instanceId: "space" };',
    }),
  ).toEqual([]);
});

test("provider definitions and unstructured strings do not count as consumers", () => {
  expect(
    rules({
      [ORPHAN]: PROVIDER,
      [NAV]: 'const duplicate = { slot: "component", componentId: "ui.orphan" }; const text = "ui.orphan";',
    }),
  ).toEqual([
    "ui-arch/unapproved-ui-plugin",
    "ui-arch/unapproved-ui-plugin",
    "ui-arch/unapproved-ui-plugin",
    "ui-arch/ui-plugin-registry",
    "ui-arch/ui-plugin-registry",
  ]);
});

test("permits kit ownership, entity field controls, theme selectors, root hooks and catalog widgets", () => {
  expect(
    rules({
      [CARD]: '<section className="rounded-[var(--radius-card)] bg-[var(--surface-card)]" />;',
      "plugins/page/object-page/src/edit-control.tsx": '<ChoiceMenu label="Space" />;',
      "plugins/page/collection/src/create-form.tsx": '<ChoiceMenu label="Status" options={fieldOptions} />;',
      "plugins/page/object-page/src/relation-add-form.tsx":
        '<ChoiceMenu label="Relation" options={relationOptions} />;',
      [NAV]: '<nav className="ui-sidebar ui-styled" />;',
      [THEME]: ".root > .ui-styled:hover { display: block; }",
      "plugins/ui/charts/src/index.ts": 'const chart = { slot: "component", componentId: "ui.charts" };',
    }),
  ).toEqual([]);
});

test("ignores selector-shaped comments in the theme", () => {
  expect(rules({ [HOME]: '<div className="ui-ghost" />;', [THEME]: "/* .ui-ghost { color: red } */" })).toEqual([
    "ui-arch/no-dead-css-class",
  ]);
});

test("recognizes context.component calls and rootComponentId across packages while rejecting self-use", () => {
  expect(
    rules({
      "plugins/ui/input/src/index.ts": 'const p = { slot: "component", componentId: "ui.input" };',
      "plugins/ui/search/src/browser.tsx": 'const Input = context.component("ui.input");',
      "plugins/ui/shell/src/index.ts": 'const s = { slot: "component", componentId: "ui.shell" };',
      "apps/madarch/src/web.ts": 'const cfg = { rootComponentId: "ui.shell" };',
    }),
  ).toEqual([]);
  expect(
    rules({
      [ORPHAN]: `${PROVIDER}\nconst Self = context.component("ui.orphan");`,
    }),
  ).toEqual(["ui-arch/unapproved-ui-plugin", "ui-arch/unapproved-ui-plugin", "ui-arch/ui-plugin-registry"]);
});

test("allows role=tablist in ui.tabs owner but rejects duplicate tablist in other plugins/ui packages", () => {
  expect(
    rules({
      "plugins/ui/tabs/src/index.ts": 'const t = { slot: "component", componentId: "ui.tabs" };',
      "plugins/ui/tabs/src/browser.tsx": '<nav role="tablist" />;',
      "plugins/ui/shell/src/page-tabs.tsx": 'const Tabs = context.component("ui.tabs");',
    }),
  ).toEqual([]);
  expect(
    rules({
      "plugins/ui/tabs/src/index.ts": 'const t = { slot: "component", componentId: "ui.tabs" };',
      "plugins/ui/tabs/src/browser.tsx": '<nav role="tablist" />;',
      "plugins/ui/page-tabs/src/browser.tsx": '<div role="tablist" />;',
      [HOME]: 'const Tabs = context.component("ui.tabs");',
    }),
  ).toEqual(["ui-arch/no-handrolled-widget", "ui-arch/unapproved-ui-plugin"]);
  expect(
    rules({
      "plugins/ui/shell/src/page-tabs.tsx": '<div role="tablist" />;',
    }),
  ).toEqual(["ui-arch/no-handrolled-widget"]);
});

test("rejects duplicate componentId owners even with an external consumer and grants neither tablist exemption", () => {
  expect(
    rules({
      "plugins/ui/tabs/src/index.ts": 'const t = { slot: "component", componentId: "ui.tabs" };',
      "plugins/ui/tabs/src/browser.tsx": '<nav role="tablist" />;',
      "plugins/ui/page-tabs/src/index.ts": 'const p = { slot: "component", componentId: "ui.tabs" };',
      "plugins/ui/page-tabs/src/browser.tsx": '<div role="tablist" />;',
      "plugins/ui/shell/src/page-tabs.tsx": 'const Tabs = context.component("ui.tabs");',
    }),
  ).toEqual([
    "ui-arch/no-handrolled-widget",
    "ui-arch/no-handrolled-widget",
    "ui-arch/unapproved-ui-plugin",
    "ui-arch/unapproved-ui-plugin",
    "ui-arch/ui-plugin-registry",
  ]);
});

test("rejects a view registration colliding with ui.tabs without granting a tablist exemption", () => {
  expect(
    rules({
      "plugins/ui/tabs/src/index.ts": 'const t = { slot: "component", componentId: "ui.tabs" };',
      "plugins/ui/tabs/src/browser.tsx": '<nav role="tablist" />;',
      "plugins/ui/shell/src/page-tabs.tsx": 'const Tabs = context.component("ui.tabs");',
      [HOME]: 'const duplicate = { slot: "component", componentId: "ui.tabs" }; <nav role="tablist" />;',
    }),
  ).toEqual([
    "ui-arch/no-handrolled-widget",
    "ui-arch/no-handrolled-widget",
    "ui-arch/unapproved-ui-plugin",
    "ui-arch/ui-plugin-registry",
  ]);
});

test("page data cannot mount the underlying table or old log viewer directly", () => {
  expect(
    rules({
      [HOME]: `
    const id = "ui.table";
    context.component(id);
    context["component"]("ui.log-viewer");
    context.component("ui.collection-view");
  `,
    }),
  ).toEqual(["ui-arch/page-collection-view", "ui-arch/page-collection-view"]);
});

test("forbids role=status, role=alert, and aria-live on raw HTML in page and view but allows them in plugins/ui", () => {
  expect(
    rules({
      [HOME]: `<p role="status">Loading</p>;`,
      "plugins/page/home/src/err.tsx": `<div role="alert">Error</div>;`,
      "plugins/page/home/src/live.tsx": `<span aria-live="polite">Saved</span>;`,
      "plugins/view/sample/src/a.tsx": `<p role="status">Empty</p>;`,
    }),
  ).toEqual([
    "ui-arch/no-handrolled-visual",
    "ui-arch/no-handrolled-visual",
    "ui-arch/no-handrolled-visual",
    "ui-arch/no-handrolled-visual",
  ]);
  expect(
    rules({
      "plugins/ui/alert/src/index.ts": `const a = { slot: "component", componentId: "ui.alert" };`,
      "plugins/ui/alert/src/browser.tsx": `<div role="alert" aria-live="assertive"><span role="status">ok</span></div>;`,
      [HOME]: `context.component("ui.alert");`,
    }),
  ).toEqual([]);
});
