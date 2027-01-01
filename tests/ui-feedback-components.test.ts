import type { UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import type { UiComponentContext, UiReactComponentProps, UiTooltipProps } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import ConfirmationPanel from "../plugins/ui/confirmation-panel/src/browser.tsx";
import OfflineAction from "../plugins/ui/offline-action/src/browser.tsx";
import PageLoading from "../plugins/ui/page-loading/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function TooltipStub({ props }: UiReactComponentProps<UiTooltipProps>) {
  return createElement("span", { "data-tooltip": props?.content }, props?.children as never);
}

const lookup = createComponentLookup(
  new Map([["ui.tooltip", { render: TooltipStub as never, framework: "react" as const }]]),
);

function contextFor(
  props: NonNullable<UiComponentContext["props"]>,
  extra?: Partial<UiComponentContext>,
): UiComponentContext {
  return {
    instanceId: "feedback-test",
    componentId: "ui.confirmation-panel",
    props,
    operations: [],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: lookup,
    ...extra,
  };
}

async function render(component: UiReactComponent, context: UiComponentContext): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  await SharedReact.act(async () => {
    host.append(mountReactComponent(component, context));
    await Promise.resolve();
  });
  return host;
}

void test("confirmation panel renders an in-flow group with its actions", async () => {
  const host = await render(ConfirmationPanel, contextFor({ className: "extra-panel", children: "Confirm?" }));
  try {
    const panel = host.querySelector('[role="group"]');
    assert.ok(panel);
    assert.ok(panel.className.includes("extra-panel"));
    assert.match(panel.textContent, /Confirm\?/);
  } finally {
    host.remove();
  }
});

void test("confirmation panel renders supplied content", async () => {
  const ctx = contextFor({
    children: [
      createElement("span", { key: "q" }, "Delete this rule?"),
      createElement("button", { key: "b" }, "Delete"),
    ],
  });
  const host = await render(ConfirmationPanel, ctx);
  try {
    assert.match(host.textContent, /Delete this rule\?/);
    assert.ok(host.querySelector("button"));
  } finally {
    host.remove();
  }
});

void test("page loading always renders animated strip state with no spinner", async () => {
  const defaultHost = await render(PageLoading, contextFor({ label: "Loading…" }));
  try {
    const strip = defaultHost.querySelector('[data-testid="page-loading-strip"]');
    assert.ok(strip);
    assert.equal(strip.getAttribute("role"), "progressbar");
    assert.equal(strip.getAttribute("aria-label"), "Loading…");
    assert.equal(defaultHost.querySelector(".page-loading-spinner"), null);
    assert.equal(defaultHost.querySelector(".page-loading-cold"), null);
    assert.equal(defaultHost.textContent, "");
  } finally {
    defaultHost.remove();
  }
  const stripHost = await render(PageLoading, contextFor({ label: "Loading…", variant: "strip" }));
  try {
    const strip = stripHost.querySelector('[data-testid="page-loading-strip"]');
    assert.ok(strip);
    assert.equal(strip.getAttribute("role"), "progressbar");
    assert.equal(strip.getAttribute("aria-label"), "Loading…");
    assert.ok(strip.querySelector('[data-state="indeterminate"]'));
  } finally {
    stripHost.remove();
  }
  const hiddenHost = await render(PageLoading, contextFor({ label: "Loading…", variant: "strip", active: false }));
  try {
    assert.equal(hiddenHost.querySelector('[data-testid="page-loading-strip"]'), null);
    assert.equal(hiddenHost.textContent, "");
  } finally {
    hiddenHost.remove();
  }
});

void test("offline action returns children when online and explains unavailable actions offline", async () => {
  const onlineHost = await render(OfflineAction, contextFor({ offline: false, children: "Connect" }));
  try {
    assert.match(onlineHost.textContent, /Connect/);
    assert.equal(onlineHost.querySelector('[data-offline="true"]'), null);
  } finally {
    onlineHost.remove();
  }
  const offlineHost = await render(OfflineAction, contextFor({ offline: true, children: "Connect" }));
  try {
    const trigger = offlineHost.querySelector('[data-offline="true"]');
    assert.ok(trigger);
    assert.equal(trigger.getAttribute("tabindex"), "0");
    assert.match(
      offlineHost.querySelector("[data-tooltip]")?.getAttribute("data-tooltip") ?? "",
      /server cannot be reached/,
    );
  } finally {
    offlineHost.remove();
  }
  const fallbackHost = await render(
    OfflineAction,
    contextFor({ offline: true, reason: "Offline now", children: "Connect" }, { hasReactComponent: () => false }),
  );
  try {
    assert.equal(fallbackHost.querySelector('[data-offline="true"]')?.getAttribute("title"), "Offline now");
  } finally {
    fallbackHost.remove();
  }
});
