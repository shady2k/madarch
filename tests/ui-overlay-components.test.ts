import "./dom.ts";
import type { ReactElement } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  UiComponentContext,
  UiDropdownMenuProps,
  UiReactComponent,
  UiReactComponentProps,
  UiTooltipProps,
} from "../packages/contracts/ui/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import DropdownMenu from "../plugins/ui/dropdown-menu/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import Tooltip from "../plugins/ui/tooltip/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { createRoot } = __modules["react-dom/client"] as Pick<typeof import("react-dom/client"), "createRoot">;
const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
const lookup = createComponentLookup(
  new Map(
    (
      [
        ["ui.button", ButtonPlugin],
        ["ui.icon", IconPlugin],
        ["ui.dropdown-menu", DropdownMenu],
        ["ui.tooltip", Tooltip],
      ] as const
    ).map(([id, render]) => [id, { render: render as UiReactComponent, framework: react.framework }]),
  ),
);

function makeContext(): UiComponentContext {
  return {
    instanceId: "overlay-test",
    componentId: "test",
    operations: [],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    component: lookup,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
}

async function render<P extends object>(Component: (args: UiReactComponentProps<P>) => ReactElement | null, props: P) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const contextProps: NonNullable<UiComponentContext["props"]> = {};
  const context: UiComponentContext = { ...makeContext(), props: { ...contextProps, ...props } };
  await SharedReact.act(async () => {
    root.render(
      SharedReact.createElement(
        UiRuntimeContext.Provider,
        { value: context },
        SharedReact.createElement(Component, { context, props }),
      ),
    );
    await Promise.resolve();
  });
  return {
    host,
    async cleanup() {
      await SharedReact.act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

void test("ui.tooltip stays closed until open and renders theme-token content in a portal", async () => {
  const trigger = SharedReact.createElement("button", { type: "button" }, "Term");
  const closed = await render(Tooltip, {
    content: "Verifiable origin",
    testId: "glossary-tip",
    children: trigger,
  } satisfies UiTooltipProps);
  try {
    assert.equal(closed.host.querySelector("button")?.textContent, "Term");
    assert.equal(document.querySelector("[data-testid=glossary-tip]"), null);
  } finally {
    await closed.cleanup();
  }

  const open = await render(Tooltip, {
    content: "Verifiable origin",
    testId: "glossary-tip",
    open: true,
    children: trigger,
  } satisfies UiTooltipProps);
  try {
    const content = document.querySelector<HTMLElement>("[data-testid=glossary-tip]");
    assert.ok(content);
    assert.equal(content.getAttribute("role"), "tooltip");
    assert.equal(content.textContent, "Verifiable origin");
    assert.match(content.className, /wiki-menu-layer/);
    assert.match(content.className, /bg-\[var\(--surface-menu\)\]/);
    assert.match(content.className, /text-ink/);
  } finally {
    await open.cleanup();
  }
});

void test("ui.tooltip disabled leaves only the trigger and plain children stay focusable", async () => {
  const disabled = await render(Tooltip, {
    content: "Hidden",
    disabled: true,
    open: true,
    children: SharedReact.createElement("button", { type: "button" }, "Locked"),
  } satisfies UiTooltipProps);
  try {
    assert.equal(disabled.host.querySelector("button")?.textContent, "Locked");
    assert.equal(document.querySelector("[role=tooltip]"), null);
  } finally {
    await disabled.cleanup();
  }

  const plain = await render(Tooltip, {
    content: "Definition",
    children: "Term",
  } satisfies UiTooltipProps);
  try {
    const span = plain.host.querySelector<HTMLElement>("span.ui-tooltip-trigger");
    assert.ok(span);
    assert.equal(span.tabIndex, 0);
    assert.equal(span.textContent, "Term");
  } finally {
    await plain.cleanup();
  }
});

void test("ui.dropdown-menu selects radio items with test ids and closes from controlled state", async () => {
  const selected: string[] = [];
  const props = {
    label: "Status",
    labelled: true,
    testId: "catalog-status",
    value: "active",
    open: true,
    items: [
      { id: "active", label: "Active", icon: "check" },
      { id: "available", label: "Available", separatorBefore: true },
    ],
    onSelect: (id: string) => selected.push(id),
  } satisfies UiDropdownMenuProps;
  const view = await render(DropdownMenu, props);
  try {
    const trigger = view.host.querySelector<HTMLButtonElement>("[data-testid=catalog-status]");
    assert.ok(trigger);
    assert.equal(trigger.textContent.includes("Status: Active"), true);
    assert.equal(trigger.getAttribute("aria-haspopup"), "menu");
    const item = document.querySelector<HTMLElement>("[data-testid=catalog-status-available]");
    assert.ok(item);
    assert.equal(item.getAttribute("role"), "menuitemradio");
    assert.equal(item.getAttribute("aria-checked"), "false");
    item.click();
    assert.deepEqual(selected, ["available"]);
  } finally {
    await view.cleanup();
  }
  assert.equal(document.querySelector("[data-testid=catalog-status-available]"), null);
});

void test("ui.dropdown-menu renders action items, shortcuts, separators, and disabled reasons", async () => {
  const selected: string[] = [];
  const view = await render(DropdownMenu, {
    label: "Actions",
    testId: "actions",
    open: true,
    items: [
      { id: "copy", label: "Copy", icon: "copy", shortcut: "Ctrl+C" },
      { id: "remove", label: "Remove", separatorBefore: true, disabled: true },
    ],
    onSelect: (id: string) => selected.push(id),
  } satisfies UiDropdownMenuProps);
  try {
    const menu = document.querySelector<HTMLElement>("[role=menu]");
    assert.ok(menu);
    assert.equal(menu.querySelectorAll("[role=separator]").length, 2);
    assert.equal(menu.querySelector("[role=menuitem][data-disabled]")?.getAttribute("aria-disabled"), "true");
    assert.equal(menu.textContent.includes("Ctrl+C"), true);
    menu.querySelector<HTMLElement>("[data-testid=actions-copy]")?.click();
    assert.deepEqual(selected, ["copy"]);
  } finally {
    await view.cleanup();
  }
});

void test("ui.dropdown-menu disabled trigger exposes disabled reason without opening", async () => {
  const view = await render(DropdownMenu, {
    label: "Status",
    labelled: true,
    disabledReason: "No permission",
    items: [{ id: "active", label: "Active" }],
  } satisfies UiDropdownMenuProps);
  try {
    const trigger = view.host.querySelector<HTMLButtonElement>("button");
    assert.ok(trigger);
    assert.equal(trigger.disabled, true);
    assert.equal(trigger.getAttribute("aria-label"), "Status");
    assert.equal(trigger.title, "Status");
    assert.equal(document.querySelector("[role=menu]"), null);
  } finally {
    await view.cleanup();
  }
});
