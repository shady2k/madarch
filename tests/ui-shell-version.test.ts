import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import SidebarPlugin from "../plugins/nav/sidebar/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import ChoiceMenuPlugin from "../plugins/ui/choice-menu/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import SearchPlugin from "../plugins/ui/search/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import ShellPlugin from "../plugins/ui/shell/src/browser.tsx";
import SpaceSwitcherPlugin from "../plugins/ui/space-switcher/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeSlots() {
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

async function mountShell(ops: readonly OperationDescriptor[], invoke: (op: string) => Promise<unknown>) {
  const slots = makeSlots();
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = await slots.renderComponent(
      { componentId: "ui.shell", instanceId: "shell-ver" },
      ops,
      invoke,
      new AbortController().signal,
    );
    await new Promise((r) => setTimeout(r, 10));
  });
  assert.ok(el);
  return el;
}

void test("ui.shell shows v2 on desktop and mobile without leaking indexed repo tree_snapshot or duplicating in sidebar", async () => {
  const ops: readonly OperationDescriptor[] = [
    { name: "repository.list", owner: "repository", description: "Repositories" },
  ];
  const invoked: string[] = [];
  const withRepo = await mountShell(ops, (op) => {
    invoked.push(op);
    return Promise.resolve({ items: [{ id: "repo-1", tree_snapshot: "f54188b6e9dffe063f07c2a3247fd4da9fb29653" }] });
  });
  assert.deepEqual(invoked, []);
  assert.equal(withRepo.querySelector('[data-testid="nav-brand-version-desktop"]')?.textContent, "v2");
  assert.equal(withRepo.querySelector('[data-testid="nav-brand-version-mobile"]')?.textContent, "v2");
  assert.equal(withRepo.querySelector('[data-testid="nav-brand"]')?.textContent.includes("f54188b"), false);
  assert.equal(withRepo.querySelector("aside#app-nav")?.textContent.includes("v2"), false);

  const withoutRepo = await mountShell([], () => Promise.resolve({ items: [] }));
  assert.equal(withoutRepo.querySelector('[data-testid="nav-brand-version-desktop"]')?.textContent, "v2");
  assert.equal(withoutRepo.querySelector('[data-testid="nav-brand-version-mobile"]')?.textContent, "v2");
});
