import type { ReactNode } from "react";
import { defineEntityTestOperation, entityTestOperations } from "../test-support/entity-test-operations.ts";
import { graphRow } from "../packages/contracts/graph/src/index.ts";
import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import OnboardingView from "../plugins/page/onboarding/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import SourcesView from "../plugins/page/sources/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const passthrough =
  (cls: string): UiReactComponent<{ readonly children?: ReactNode }> =>
  ({ props }) =>
    SharedReact.createElement("div", { className: cls }, props?.children);

function makeContext(
  invoke: UiComponentContext["invoke"],
  operations: UiComponentContext["operations"],
): UiComponentContext {
  const names = [
    ["ui.reading-content", "mock-reading"],
    ["ui.diagram-frame", "mock-diagram"],
    ["ui.disclosure", "mock-disclosure"],
    ["ui.definition-list", "mock-dl"],
    ["ui.evidence-panel", "mock-evidence"],
    ["ui.statement-link", "mock-stmt"],
    ["ui.alert", "mock-alert"],
    ["ui.card", "mock-card"],
    ["ui.page-loading", "mock-page-loading"],
    ["ui.input", "mock-input"],
    ["ui.button", "mock-btn"],
    ["ui.badge", "mock-badge"],
  ] as const;
  const map = new Map<string, { render: UiReactComponent; framework: "react" }>(
    names.map(([id, cls]) => [id, { render: passthrough(cls), framework: "react" as const }]),
  );
  map.set("ui.page-header", { render: PageHeaderPlugin, framework: "react" });
  return {
    instanceId: "section-headings",
    componentId: "test",
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: createComponentLookup(map),
    invoke,
    renderBlock: () => document.createElement("div"),
    operations,
    route: [],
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

function assertHeadingTokens(headings: NodeListOf<HTMLHeadingElement>): void {
  assert.ok(headings.length > 0, "expected at least one section heading");
  for (const h2 of headings) {
    assert.ok(!h2.classList.contains("text-section"), `unexpected text-section on ${h2.textContent}`);
    assert.ok(h2.classList.contains("text-h2"), `expected text-h2 on ${h2.textContent}`);
    assert.ok(h2.className.includes("leading-[var(--fs-h2-line)]"), "expected --fs-h2-line leading");
  }
}

const listWorkspaces = defineEntityTestOperation("workspace.list", graphRow);

void test("onboarding and sources render section headings with text-h2", async () => {
  const onboardingCtx = makeContext(
    (op) => Promise.resolve(op === listWorkspaces.name ? { workspaces: [] } : { templates: [] }),
    [],
  );
  const onboardingHost = await mount(
    () => SharedReact.createElement(OnboardingView, { context: onboardingCtx }),
    onboardingCtx,
  );
  try {
    assertHeadingTokens(onboardingHost.querySelectorAll("h2"));
  } finally {
    onboardingHost.remove();
  }

  const sourcesCtx = makeContext(
    () => Promise.resolve({ items: [] }),
    [
      { name: entityTestOperations("repository").list.name, owner: "repository", description: "Repositories" },
      { name: entityTestOperations("document").list.name, owner: "document", description: "Documents" },
    ],
  );
  const sourcesHost = await mount(
    () =>
      SharedReact.createElement(SourcesView, { context: sourcesCtx, props: PRODUCT_MANAGEMENT_PRESET.views.sources }),
    sourcesCtx,
  );
  try {
    assertHeadingTokens(sourcesHost.querySelectorAll("h2"));
  } finally {
    sourcesHost.remove();
  }
});

void test("ui.page-header section variant renders h2 with text-h2 and description with text-body", async () => {
  const ctx = makeContext(() => Promise.resolve({}), []);
  const host = await mount(
    () =>
      SharedReact.createElement(PageHeaderPlugin, {
        context: ctx,
        props: { variant: "section", title: "Интерфейс", description: "Личные параметры отображения." },
      }),
    ctx,
  );
  try {
    const header = host.querySelector(".page-header-section");
    assert.ok(header, "expected .page-header-section wrapper");
    const h2 = header.querySelector("h2");
    assert.ok(h2, "expected h2 inside section header");
    assert.equal(h2.textContent.trim(), "Интерфейс");
    assert.ok(h2.classList.contains("text-h2"));
    assert.ok(h2.classList.contains("font-semibold"));
    assert.ok(h2.className.includes("leading-[var(--fs-h2-line)]"));
    assert.ok(h2.className.includes("[font-family:var(--font-sans)]"));
    const desc = header.querySelector("p");
    assert.ok(desc, "expected description paragraph");
    assert.equal(desc.textContent.trim(), "Личные параметры отображения.");
    assert.ok(desc.classList.contains("text-body"));
    assert.equal(header.querySelector("h1"), null, "section variant must not render h1");
  } finally {
    host.remove();
  }
});
