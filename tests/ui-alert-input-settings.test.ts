import PageLoadingPlugin from "../plugins/ui/page-loading/src/browser.tsx";
import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type {
  UiAlertVariant,
  UiAriaBool,
  UiButtonProps,
  UiComponentContext,
  UiReactComponent,
  UiInputType,
  UiRef,
} from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import TextareaPlugin from "../plugins/ui/textarea/src/browser.tsx";
import WorkspaceSettingsPlugin from "../plugins/ui/workspace-settings/src/browser.tsx";
import SettingsView from "../plugins/page/settings/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const ALERT_VARIANTS: readonly { readonly variant: UiAlertVariant; readonly border: string; readonly bg: string }[] = [
  { variant: "default", border: "border-line", bg: "bg-[var(--surface-soft)]" },
  { variant: "warning", border: "border-[var(--facet-key-line)]", bg: "bg-[var(--facet-key-soft)]" },
  { variant: "problem", border: "border-[var(--facet-risk-line)]", bg: "bg-[var(--facet-risk-soft)]" },
];

type InvalidValue = UiAriaBool | "grammar" | "spelling" | undefined;
const INVALID_CASES: readonly { readonly value: InvalidValue; readonly expected: string }[] = [
  { value: undefined, expected: "false" },
  { value: false, expected: "false" },
  { value: "false", expected: "false" },
  { value: true, expected: "true" },
  { value: "true", expected: "true" },
  { value: "grammar", expected: "grammar" },
  { value: "spelling", expected: "spelling" },
];

function makeI18n(): Localization {
  return {
    language: () => "en",
    languages: () => ["ru", "en"],
    select: () => undefined,
    subscribe: () => () => undefined,
    translate: (_ns, dicts, key) => dicts.en?.[key] ?? key,
  };
}

function makeContext(overrides?: Readonly<Record<string, UiReactComponent>>): UiComponentContext {
  const base: Record<string, UiReactComponent> = {
    "ui.alert": AlertPlugin as UiReactComponent,
    "ui.button": ButtonPlugin as UiReactComponent,
    "ui.card": CardPlugin as UiReactComponent,
    "ui.icon": IconPlugin as UiReactComponent,
    "ui.input": InputPlugin as UiReactComponent,
    "ui.textarea": TextareaPlugin as UiReactComponent,
    "ui.workspace-settings": WorkspaceSettingsPlugin as UiReactComponent,
    "ui.page-header": PageHeaderPlugin as UiReactComponent,
    "ui.tabs": TabsPlugin as UiReactComponent,
    "ui.page-loading": PageLoadingPlugin as UiReactComponent,
  };
  const map = new Map<string, { render: UiReactComponent; framework: "react" }>(
    Object.entries({ ...base, ...overrides }).map(([id, render]) => [id, { render, framework: "react" as const }]),
  );
  return {
    instanceId: "settings-fixture",
    componentId: "ui.workspace-settings",
    component: createComponentLookup(map),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    invoke: () => Promise.resolve({}),
    renderBlock: () => document.createElement("div"),
    operations: [],
    route: ["settings"],
    signal: new AbortController().signal,
  };
}

async function mount(render: () => ReturnType<typeof SharedReact.createElement>, context: UiComponentContext) {
  const host = document.body.appendChild(document.createElement("div"));
  await SharedReact.act(async () => {
    host.append(mountReactComponent(render, context));
    await Promise.resolve();
  });
  return host;
}

void test("ui.alert uses uniform 1px facet borders instead of border-s-4 and keeps variants distinct", async () => {
  const context = makeContext();
  const children = ALERT_VARIANTS.map(({ variant }) =>
    SharedReact.createElement(AlertPlugin, {
      key: variant,
      context,
      props: {
        variant,
        title: `${variant} title`,
        children: SharedReact.createElement("span", { "data-icon": "info" }, `${variant} body`),
      },
    }),
  );
  const host = await mount(() => SharedReact.createElement("div", null, ...children), context);
  try {
    for (const { variant, border, bg } of ALERT_VARIANTS) {
      const el = host.querySelector<HTMLElement>(`[role="alert"][data-variant="${variant}"]`);
      assert.ok(el, `missing alert for variant ${variant}`);
      assert.ok(el.classList.contains("border"), `${variant} should have uniform 1px border`);
      assert.ok(el.classList.contains("rounded-[var(--radius-card)]"), `${variant} should keep card radius`);
      assert.ok(el.classList.contains(border), `${variant} should use ${border}`);
      assert.ok(el.classList.contains(bg), `${variant} should use ${bg}`);
      assert.ok(!el.className.includes("border-s-"), `${variant} must not use border-s-*`);
      assert.ok(el.textContent.includes(`${variant} title`));
      assert.equal(el.querySelector(`[data-icon="info"]`)?.textContent, `${variant} body`);
    }
  } finally {
    host.remove();
  }
});

void test("ui.input matches ui.textarea data-aria-invalid contract for all aria-invalid values", async () => {
  const context = makeContext();
  const rows = INVALID_CASES.map(({ value }, idx) =>
    SharedReact.createElement(
      "div",
      { key: String(idx), "data-case": String(idx) },
      SharedReact.createElement(InputPlugin, {
        context,
        props:
          value === undefined ? { name: `in-${String(idx)}` } : { name: `in-${String(idx)}`, "aria-invalid": value },
      }),
      SharedReact.createElement(TextareaPlugin, {
        context,
        props:
          value === undefined ? { name: `ta-${String(idx)}` } : { name: `ta-${String(idx)}`, "aria-invalid": value },
      }),
    ),
  );
  const host = await mount(() => SharedReact.createElement("div", null, ...rows), context);
  try {
    for (const [idx, { value, expected }] of INVALID_CASES.entries()) {
      const row = host.querySelector(`[data-case="${String(idx)}"]`);
      const input = row?.querySelector("input");
      const textarea = row?.querySelector("textarea");
      assert.ok(input && textarea);
      assert.equal(input.dataset.ariaInvalid, expected, `input mismatch for case ${String(idx)}`);
      assert.equal(input.dataset.ariaInvalid, textarea.dataset.ariaInvalid, `diverged for case ${String(idx)}`);
      assert.equal(input.getAttribute("aria-invalid"), value === undefined ? null : String(value));
    }
  } finally {
    host.remove();
  }
});

void test("view.settings omits duplicate Entity catalog button and renders interface controls via ui.button", async () => {
  installLocalization(makeI18n());
  const seen: UiButtonProps[] = [];
  const spyButton: UiReactComponent<UiButtonProps> = (input) => {
    const props = (input.props ?? input.context.props ?? {}) as UiButtonProps;
    seen.push(props);
    return SharedReact.createElement(ButtonPlugin, { context: input.context, props });
  };
  const context = makeContext({ "ui.button": spyButton as UiReactComponent });
  const host = await mount(() => SharedReact.createElement(SettingsView, { context }), context);
  try {
    assert.equal(
      seen.find((p) => p.href === "#catalog"),
      undefined,
    );
    assert.equal(host.querySelector(`a[href="#catalog"]`), null);
    assert.ok(seen.length > 0, "expected settings controls to render via ui.button");
  } finally {
    host.remove();
    installLocalization(undefined);
  }
});

void test("public button link and control refs receive their native elements", async () => {
  const anchor: UiRef<HTMLAnchorElement> = { current: null };
  const button: UiRef<HTMLButtonElement> = { current: null };
  const context = makeContext();
  const Button = context.component<UiButtonProps>("ui.button");
  const host = await mount(
    () =>
      SharedReact.createElement(
        "div",
        null,
        SharedReact.createElement(Button, { href: "#target", ref: anchor }),
        SharedReact.createElement(Button, { ref: button }),
      ),
    context,
  );
  try {
    assert.ok(anchor.current instanceof HTMLAnchorElement);
    assert.equal(anchor.current.getAttribute("href"), "#target");
    assert.ok(button.current instanceof HTMLButtonElement);
  } finally {
    host.remove();
  }
});

void test("the public input type selects the native input control", async () => {
  const type: UiInputType = "email";
  const context = makeContext();
  const host = await mount(() => SharedReact.createElement(InputPlugin, { context, props: { type } }), context);
  try {
    assert.equal(host.querySelector("input")?.type, type);
  } finally {
    host.remove();
  }
});
