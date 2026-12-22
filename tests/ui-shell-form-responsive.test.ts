import "./dom.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiComponentContext, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import ChoiceMenuPlugin from "../plugins/ui/choice-menu/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import SearchPlugin from "../plugins/ui/search/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import ShellPlugin from "../plugins/ui/shell/src/browser.tsx";
import SpaceSwitcherPlugin from "../plugins/ui/space-switcher/src/browser.tsx";
import SidebarPlugin from "../plugins/nav/sidebar/src/browser.tsx";
import { AddRelationForm } from "../plugins/view/object-page/src/relation-add-form.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LONG_TITLE = "Dogfooding madarch kernel-v2: verification milestone with an extremely long title";
const LONG_ID = "milestone-019f0000-0000-7000-8000-000000000001";

const OPS: OperationDescriptor[] = [
  {
    name: "milestone.list",
    owner: "milestone",
    description: "Milestones",
    collection: { space: "Сущности", label: "Вехи", columns: ["title"] },
  },
];

function relationContext(): UiComponentContext {
  const registry = new Map<string, { render: UiReactComponent; framework: "react" }>([
    ["ui.alert", { render: AlertPlugin as UiReactComponent, framework: "react" }],
    ["ui.button", { render: ButtonPlugin as UiReactComponent, framework: "react" }],
    ["ui.card", { render: CardPlugin as UiReactComponent, framework: "react" }],
    ["ui.choice-menu", { render: ChoiceMenuPlugin as UiReactComponent, framework: "react" }],
    ["ui.disclosure", { render: DisclosurePlugin as UiReactComponent, framework: "react" }],
    ["ui.field-label", { render: FormPlugin as UiReactComponent, framework: "react" }],
    ["ui.form", { render: FormPlugin as UiReactComponent, framework: "react" }],
    ["ui.icon", { render: IconPlugin as UiReactComponent, framework: "react" }],
    ["ui.input", { render: InputPlugin as UiReactComponent, framework: "react" }],
  ]);
  return {
    instanceId: "rel-responsive",
    componentId: "view.object-page",
    signal: new AbortController().signal,
    component: createComponentLookup(registry),
    operations: OPS,
    invoke: (name) =>
      Promise.resolve(name === "milestone.list" ? { items: [{ id: LONG_ID, title: LONG_TITLE }] } : { items: [] }),
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
}

function shellSlots() {
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  return loadSlots([
    { ...react, url: "/ui/0.js", componentId: "ui.shell", render: ShellPlugin },
    { ...react, url: "/ui/1.js", componentId: "ui.button", render: ButtonPlugin },
    { ...react, url: "/ui/2.js", componentId: "ui.badge", render: BadgePlugin },
    { ...react, url: "/ui/3.js", componentId: "ui.input", render: InputPlugin },
    { ...react, url: "/ui/4.js", componentId: "ui.icon", render: IconPlugin },
    { ...react, url: "/ui/5.js", componentId: "ui.search", render: SearchPlugin },
    { ...react, url: "/ui/6.js", componentId: "ui.space-switcher", render: SpaceSwitcherPlugin },
    { ...react, url: "/ui/7.js", componentId: "nav.sidebar", render: SidebarPlugin },
    { ...react, url: "/ui/8.js", componentId: "ui.sheet", render: SheetPlugin },
    { ...react, url: "/ui/9.js", componentId: "ui.choice-menu", render: ChoiceMenuPlugin },
  ]);
}

async function mountRelationForm(root: HTMLElement): Promise<void> {
  const context = relationContext();
  await SharedReact.act(async () => {
    root.append(
      mountReactComponent(
        ({ context: ctx }) =>
          SharedReact.createElement(AddRelationForm, {
            context: ctx,
            prefix: "task",
            entityId: "task-1",
            schema: { key: ["id"], fields: [], relationsOut: ["part_of"], relationsIn: [] },
            onLinked: () => {},
          }),
        context,
      ),
    );
    await Promise.resolve();
    await Promise.resolve();
  });
}

void test("AddRelationForm constrains fieldset, ChoiceMenu triggers, and Input width for 390px viewports", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  try {
    await mountRelationForm(root);
    const fieldset = root.querySelector("fieldset");
    assert.ok(fieldset);
    assert.match(fieldset.className, /\bmin-w-0\b/);
    assert.match(fieldset.className, /\bw-full\b/);
    assert.match(fieldset.className, /\bmax-w-full\b/);
    const triggers = [...root.querySelectorAll("button[aria-haspopup='menu']")];
    assert.ok(triggers.length >= 3);
    for (const btn of triggers) {
      assert.match(btn.className, /\bmax-w-full\b/);
      assert.match(btn.className, /\bmin-w-0\b/);
      assert.match(btn.className, /\boverflow-hidden\b/);
    }
    const input = root.querySelector("input");
    assert.ok(input);
    assert.match(input.className, /\bmin-w-0\b/);
    assert.match(input.className, /\bmax-w-full\b/);
  } finally {
    root.remove();
  }
});

void test("ui.shell expands space-switcher on narrow screens and hides divider on mobile", async () => {
  const slots = shellSlots();
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = await slots.renderComponent(
      { componentId: "ui.shell", instanceId: "sh-mobile" },
      OPS,
      () => Promise.resolve({ items: [] }),
      new AbortController().signal,
    );
  });
  assert.ok(el);
  const switcherWrap = el.querySelector(".shell-product-switcher");
  assert.ok(switcherWrap);
  assert.match(switcherWrap.className, /\bflex-1\b/);
  assert.match(switcherWrap.className, /\bmin-w-0\b/);
  const divider = el.querySelector(".shell-product-divider");
  assert.ok(divider);
  assert.match(divider.className, /\bhidden\b/);
  assert.match(divider.className, /\bmd:inline\b/);
  const trigger = switcherWrap.querySelector("button[aria-haspopup='menu']");
  assert.ok(trigger);
  assert.match(trigger.className, /\bmax-w-full\b/);
});

void test("theme-default removes duplicate mobile workspace padding and route-scoped milestone title rules", () => {
  const tokens = readFileSync("plugins/ui/theme-default/src/styles/tokens.css", "utf8");
  const styles = readFileSync("plugins/ui/theme-default/src/styles/index.css", "utf8");
  const pageHeader = readFileSync("plugins/ui/page-header/src/browser.tsx", "utf8");
  assert.match(tokens, /--fs-title:\s*26px;/);
  assert.doesNotMatch(tokens, /--fs-title:\s*21px;/);
  assert.match(tokens, /--fs-home-title:\s*26px;/);
  assert.match(tokens, /--fs-home-title-mobile:\s*21px;/);
  assert.match(tokens, /--fs-home-lead:\s*20px;/);
  assert.match(tokens, /--fs-home-lead-mobile:\s*18px;/);
  assert.match(styles, /main#workspace\s*\{\s*padding:\s*0;/);
  assert.match(styles, /\.shell-product-switcher\s*\{\s*min-inline-size:\s*96px;/);
  assert.doesNotMatch(styles, /collection\/milestone\.list/);
  assert.match(pageHeader, /!text-\[21px\]\s+min-\[741px\]:!text-\[26px\]/);
});

void test("ru locales use concise Решения and Правила menu labels", () => {
  const preset = JSON.parse(readFileSync("plugins/preset/product-management/locales/ru.json", "utf8")) as Record<
    string,
    string
  >;
  const adr = JSON.parse(readFileSync("plugins/entity/adr/locales/ru.json", "utf8")) as Record<string, string>;
  const rule = JSON.parse(readFileSync("plugins/entity/rule/locales/ru.json", "utf8")) as Record<string, string>;
  assert.equal(preset["section-adr"], "Решения");
  assert.equal(preset["section-rule"], "Правила");
  assert.equal(adr.label, "Решения");
  assert.equal(rule.menu, "Правила");
});
