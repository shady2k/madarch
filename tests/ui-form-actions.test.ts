import "./dom.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import type { UiComponentContext, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lookup = createComponentLookup(
  new Map<string, { render: UiReactComponent; framework: "react" }>([
    ["ui.button", { render: ButtonPlugin as UiReactComponent, framework: "react" }],
    ["ui.form", { render: FormPlugin, framework: "react" }],
    ["ui.field-label", { render: FormPlugin, framework: "react" }],
    ["ui.form-actions", { render: FormPlugin, framework: "react" }],
    ["ui.form-layout", { render: FormPlugin, framework: "react" }],
  ]),
);

function mount(
  componentId: string,
  props: NonNullable<UiComponentContext["props"]>,
  plugin: UiReactComponent = FormPlugin as UiReactComponent,
): HTMLElement {
  const context: UiComponentContext = {
    instanceId: `${componentId}-test`,
    componentId,
    props,
    operations: [],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: lookup,
  };
  let host: HTMLElement | undefined;
  void SharedReact.act(() => {
    host = mountReactComponent(plugin, context);
  });
  assert.ok(host);
  return host;
}

void test("ui.form-actions renders the UI Kit action row container", () => {
  const host = mount("ui.form-actions", {
    className: "custom-actions",
    "aria-label": "Source actions",
    children: "body",
  });
  const actions = host.firstElementChild;
  assert.ok(actions instanceof HTMLElement);
  assert.equal(actions.tagName, "DIV");
  assert.ok(actions.classList.contains("ui-form-actions"));
  assert.ok(actions.classList.contains("custom-actions"));
  assert.equal(actions.getAttribute("aria-label"), "Source actions");
  assert.equal(actions.textContent, "body");
});

void test("ui.form keeps its UI Kit hook and ui.button carries the button class", () => {
  const form = mount("ui.form", { stacked: true, children: "fields" }).querySelector("form");
  assert.ok(form);
  assert.ok(form.classList.contains("ui-form"));
  assert.ok(form.classList.contains("gap-4"));

  const button = mount("ui.button", { children: "Connect" }, ButtonPlugin as UiReactComponent).querySelector("button");
  assert.ok(button);
  assert.ok(button.classList.contains("ui-button"));
});

void test("ui.form embedded and field-action layout expose their UI Kit hooks", () => {
  const form = mount("ui.form", { embedded: true, children: "fields" }).querySelector("form.ui-form");
  assert.ok(form);
  assert.ok(form.classList.contains("ui-form-embedded"));
  assert.equal(form.classList.contains("my-4"), false);
  const layout = mount("ui.form-layout", { variant: "field-action", children: "row" }).querySelector(".ui-form-layout");
  assert.ok(layout);
  assert.equal(layout.getAttribute("data-variant"), "field-action");
  const button = mount(
    "ui.button",
    { size: "field", children: "Verify" },
    ButtonPlugin as UiReactComponent,
  ).querySelector("button[data-size=field]");
  assert.ok(button);
  assert.match(button.className, /h-\[var\(--control-page\)\]/);
});

void test("theme CSS guarantees button spacing and responsive form actions", () => {
  const css = fs.readFileSync("plugins/ui/theme-default/src/styles/index.css", "utf8");
  assert.match(
    css,
    /\.ui-button \+ \.ui-button\s*\{[^}]*margin-inline-start:\s*max\(8px,\s*calc\(2 \* var\(--spacing,\s*4px\)\)\)/s,
  );
  assert.match(css, /\.ui-form-actions\s*\{[^}]*display:\s*flex[^}]*flex-wrap:\s*wrap/s);
  assert.match(css, /\.ui-form-actions\s*\{[^}]*gap:\s*max\(8px,\s*calc\(2 \* var\(--spacing,\s*4px\)\)\)/s);
  assert.match(css, /:where\([\s\S]*\[role="group"\][\s\S]*\.ui-button \+ \.ui-button[\s\S]*margin-inline-start:\s*0/);
  assert.match(css, /@media \(max-width: 440px\)\s*\{[\s\S]*?\.ui-form-actions\s*\{[^}]*flex-direction:\s*column/s);
  assert.match(css, /@container \(max-width: 440px\)\s*\{[\s\S]*?\.ui-form-actions\s*\{[^}]*flex-direction:\s*column/s);
  assert.match(
    css,
    /\.ui-form-layout\[data-variant="field-action"\]\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\) auto/s,
  );
  assert.match(
    css,
    /@container \(max-width: 560px\)\s*\{[\s\S]*?\.ui-form-layout\[data-variant="field-action"\]\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s,
  );
  assert.match(css, /\.ui-form\.ui-form-embedded\s*\{[^}]*max-width:\s*none/s);
});
