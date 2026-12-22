import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import { ObjectDetails } from "../plugins/view/object-page/src/sections.tsx";
import OnboardingView from "../plugins/view/onboarding/src/browser.tsx";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import SourcesView from "../plugins/view/sources/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const passthrough =
  (cls: string): UiReactComponent<{ readonly children?: unknown }> =>
  ({ props }) =>
    SharedReact.createElement(
      "div",
      { className: cls },
      props?.children as ReturnType<typeof SharedReact.createElement>,
    );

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
    ["ui.page-header", "mock-header"],
    ["ui.alert", "mock-alert"],
    ["ui.card", "mock-card"],
    ["ui.skeleton", "mock-skeleton"],
    ["ui.input", "mock-input"],
    ["ui.button", "mock-btn"],
    ["ui.badge", "mock-badge"],
  ] as const;
  const map = new Map<string, { render: UiReactComponent<{ readonly children?: unknown }>; framework: "react" }>(
    names.map(([id, cls]) => [id, { render: passthrough(cls), framework: "react" as const }]),
  );
  return {
    component: createComponentLookup(map),
    invoke,
    navigate: () => undefined,
    renderBlock: () => document.createElement("div"),
    operations,
    route: [],
    theme: "light",
    signal: new AbortController().signal,
  } as unknown as UiComponentContext;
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

void test("object-page uses text-h2 headings and keeps only prose fields inside --prose", async () => {
  const context = makeContext(() => Promise.resolve({}), []);
  const host = await mount(
    () =>
      SharedReact.createElement(ObjectDetails, {
        context,
        id: "dgm-1",
        revision: 1,
        entity: { description: "Prose body", content: "flowchart LR\nA-->B" },
        skip: [],
        owner: "diagram",
        metadata: {
          space: "project",
          label: "Diagram",
          columns: [],
          fields: { description: "markdown", content: "mermaid" },
        },
      }),
    context,
  );
  try {
    assertHeadingTokens(host.querySelectorAll("h2"));
    const mdSection = host.querySelector(".mock-reading")?.closest("section");
    const dgSection = host.querySelector(".mock-diagram")?.closest("section");
    assert.ok(mdSection?.className.includes("max-w-[var(--prose)]"));
    assert.ok(dgSection && !dgSection.className.includes("max-w-[var(--prose)]"));
    assert.ok(dgSection.classList.contains("min-w-0"));
  } finally {
    host.remove();
  }
});

void test("onboarding and sources render section headings with text-h2", async () => {
  const onboardingCtx = makeContext(
    (op) => Promise.resolve(op === "workspace.list" ? { workspaces: [] } : { templates: [] }),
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

  const sourcesCtx = makeContext(() => Promise.resolve({ items: [] }), [
    { name: "repository.list", kind: "query" },
    { name: "document.list", kind: "query" },
  ] as unknown as UiComponentContext["operations"]);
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
