import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiTabsProps } from "../packages/contracts/ui/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { buildRootContext } from "../plugins/interface/web/src/workspace-node-hooks.ts";
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = __modules["react-dom/client"] as {
  readonly createRoot: (el: Element) => { render(node: unknown): void; unmount(): void };
};

const HOME_TABS = [
  { id: "map", label: "Карта проекта" },
  { id: "changes", label: "Что изменилось" },
  { id: "work", label: "Работа" },
] as const;

async function mountTabs(): Promise<{ readonly host: HTMLElement; readonly unmount: () => Promise<void> }> {
  const slots = loadSlots([
    {
      slot: "component",
      version: "1.0.0",
      framework: "react",
      url: "/tabs.js",
      componentId: "ui.tabs",
      render: TabsPlugin,
    },
  ]);
  const ctx = buildRootContext(
    slots,
    "ui.tabs",
    { operations: [], signal: new AbortController().signal },
    () => Promise.resolve({}),
    { route: [], pages: [], reload: () => undefined },
  );
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await SharedReact.act(() => {
    const Tabs = slots.component<UiTabsProps>("ui.tabs");
    const view = SharedReact.createElement(Tabs, { activeId: "map", label: "Sections", items: HOME_TABS });
    root.render(SharedReact.createElement(UiRuntimeContext.Provider, { value: ctx }, view));
  });
  return {
    host,
    unmount: async () => {
      await SharedReact.act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

void test("default ui.tabs triggers use 7px horizontal padding to fit on 390px screens", async () => {
  const mounted = await mountTabs();
  try {
    const triggers = [...mounted.host.querySelectorAll<HTMLAnchorElement>('[role="tab"]')];
    assert.equal(triggers.length, 3);
    for (const el of triggers) {
      const tokens = new Set(el.className.split(/\s+/));
      assert.ok(tokens.has("px-[7px]"), `expected px-[7px] on tab "${el.textContent}"`);
      assert.equal(tokens.has("px-3"), false);
    }
  } finally {
    await mounted.unmount();
  }
});

void test("default ui.tabs list collapses gap on narrow screens to fit five Russian tabs at 390px", async () => {
  const mounted = await mountTabs();
  try {
    const list = mounted.host.querySelector('[role="tablist"]');
    assert.ok(list, "expected tablist");
    const tokens = new Set(list.className.split(/\s+/));
    assert.ok(tokens.has("gap-0"), `expected gap-0 on tablist, got "${list.className}"`);
    assert.ok(tokens.has("sm:gap-1"), `expected sm:gap-1 on tablist, got "${list.className}"`);
    assert.ok(tokens.has("overflow-x-auto"), "expected overflow-x-auto on tablist");
    assert.ok(tokens.has("flex-nowrap"), "expected flex-nowrap on tablist");
  } finally {
    await mounted.unmount();
  }
});
