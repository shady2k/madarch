import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReactElement } from "react";
import type { UiComponentContext, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { workspaceLoaderScript } from "../plugins/interface/web/src/workspace-loader.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface ReactApi {
  readonly act: (cb: () => void) => Promise<void>;
  readonly createElement: (
    type: unknown,
    props?: Record<string, unknown> | null,
    ...children: unknown[]
  ) => ReactElement;
  readonly useEffect: (effect: () => void, deps?: readonly unknown[]) => void;
  readonly useState: <T>(initial: T) => [T, (next: T | ((prev: T) => T)) => void];
}
interface ReactDomClientApi {
  readonly createRoot: (c: Element) => { readonly render: (el: ReactElement) => void; readonly unmount: () => void };
}
const { act, createElement, useEffect, useState } = __modules.react as ReactApi;
const { createRoot } = __modules["react-dom/client"] as ReactDomClientApi;

const badgeContrib = (url: string, version: string, render: UiReactComponent) => ({
  slot: "component" as const,
  version,
  url,
  componentId: "ui.badge",
  framework: "react" as const,
  render,
});

function makeHarness(Badge: unknown, onMount: () => void) {
  return function WorkspaceHarness() {
    const [filter, setFilter] = useState("open");
    const [docId, setDocId] = useState("doc-1");
    useEffect(() => {
      onMount();
    }, []);
    return createElement(
      "div",
      null,
      createElement("input", { "data-testid": "draft-input", defaultValue: "initial-note" }),
      createElement(
        "button",
        {
          "data-testid": "filter-btn",
          onClick: () => {
            setFilter("closed");
          },
        },
        filter,
      ),
      createElement(
        "button",
        {
          "data-testid": "doc-btn",
          onClick: () => {
            setDocId("doc-42");
          },
        },
        docId,
      ),
      createElement(Badge),
    );
  };
}

function makeRootCtx(slots: ReturnType<typeof loadSlots>): UiComponentContext {
  return {
    instanceId: "root",
    componentId: "ui.root",
    operations: [],
    invoke: () => Promise.resolve(undefined),
    signal: new AbortController().signal,
    renderBlock: slots.renderBlock,
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: slots.component,
  };
}

async function exerciseLiveRegistry(host: HTMLElement, slots: ReturnType<typeof loadSlots>, BadgeV2: UiReactComponent) {
  const input = host.querySelector('[data-testid="draft-input"]') as HTMLInputElement;
  const btn = host.querySelector('[data-testid="filter-btn"]') as HTMLButtonElement;
  const docBtn = host.querySelector('[data-testid="doc-btn"]') as HTMLButtonElement;
  await act(() => {
    input.value = "unsaved user draft";
    btn.click();
    docBtn.click();
  });
  await act(() => {
    slots.update([badgeContrib("/ui/0.js?v=bad", "1.0.1", undefined as unknown as UiReactComponent)]);
  });
  assert.equal(host.querySelector('[data-testid="badge"]')?.textContent, "BADGE_V1");
  await act(() => {
    slots.update([badgeContrib("/ui/0.js?v=2", "1.0.2", BadgeV2)]);
  });
  assert.equal(host.querySelector('[data-testid="badge"]')?.textContent, "BADGE_V2");
  return [btn.textContent, docBtn.textContent, input.value];
}

void test("react-registry updates replaced component without losing sibling state or crashing on bad updates", async () => {
  const BadgeV1: UiReactComponent = () => createElement("span", { "data-testid": "badge" }, "BADGE_V1");
  const BadgeV2: UiReactComponent = () => createElement("span", { "data-testid": "badge" }, "BADGE_V2");
  let siblingMounts = 0;
  const slots = loadSlots([badgeContrib("/ui/0.js?v=1", "1.0.0", BadgeV1)]);
  const Harness = makeHarness(slots.component("ui.badge"), () => {
    siblingMounts += 1;
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(() => {
      root.render(createElement(UiRuntimeContext.Provider, { value: makeRootCtx(slots) }, createElement(Harness)));
    });
    const state = await exerciseLiveRegistry(host, slots, BadgeV2);
    assert.deepEqual([...state, siblingMounts], ["closed", "doc-42", "unsaved user draft", 1]);
    const script = workspaceLoaderScript(
      [{ slot: "component", componentId: "ui.badge", url: "/ui/0.js?v=1" }],
      "ui.badge",
    );
    assert.match(script, /new EventSource\("\/api\/ui\/events"\)/);
    assert.match(script, /Module reload failed, keeping previous:/);
  } finally {
    await act(() => {
      root.unmount();
    });
    host.remove();
  }
});
