import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import EventsView from "../plugins/page/logs/src/events.tsx";
import CollectionView from "../plugins/ui/collection-view/src/browser.tsx";
import TableView from "../plugins/ui/table/src/browser.tsx";
import Skeleton from "../plugins/ui/skeleton/src/browser.tsx";
import PageHeader from "../plugins/ui/page-header/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lookup = createComponentLookup(
  new Map([
    ["ui.badge", { render: BadgePlugin, framework: "react" }],
    ["ui.button", { render: ButtonPlugin, framework: "react" }],
    ["ui.icon", { render: IconPlugin, framework: "react" }],
    ["ui.collection-view", { render: CollectionView, framework: "react" }],
    ["ui.table", { render: TableView, framework: "react" }],
    ["ui.skeleton", { render: Skeleton, framework: "react" }],
    ["ui.page-header", { render: PageHeader, framework: "react" }],
    ["ui.sheet", { render: SheetPlugin, framework: "react" }],
  ]),
);

const FEED = [
  {
    id: "e1",
    seq: 1,
    topic: "entity.created",
    summary: "First event",
    occurredAt: "2026-12-21T12:00:00Z",
    payload: { seq: 1 },
  },
  {
    id: "e2",
    seq: 2,
    topic: "entity.created",
    summary: "Middle event",
    occurredAt: "2026-12-21T11:00:00Z",
    payload: { seq: 2 },
  },
  {
    id: "e3",
    seq: 3,
    topic: "entity.created",
    summary: "Last event",
    occurredAt: "2026-12-21T10:00:00Z",
    payload: { seq: 3 },
  },
];

function mountFeed(items: readonly unknown[]): HTMLElement {
  const el = mountReactComponent(EventsView, {
    instanceId: "feed-focus-test",
    componentId: "page.events",
    operations: [{ name: "events.list", owner: "events", description: "List events" }],
    invoke: () => Promise.resolve({ items }),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: lookup,
    props: { embedded: true },
  });
  document.body.appendChild(el);
  return el;
}

async function waitForFocus(expected: Element, label: string): Promise<void> {
  for (let i = 0; i < 20 && document.activeElement !== expected; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
  }
  assert.equal(document.activeElement, expected, label);
}

async function openMiddleSheet(button: HTMLButtonElement): Promise<Element> {
  button.focus();
  await SharedReact.act(() => {
    button.click();
  });
  const dialog = document.querySelector("[role=\x27dialog\x27]");
  assert.ok(dialog && dialog.textContent.includes("Middle event"));
  return dialog;
}

void test("Events restores focus to the middle row button on Escape and Close", async () => {
  let el: HTMLElement | undefined;
  try {
    await SharedReact.act(() => {
      el = mountFeed(FEED);
    });
    assert.ok(el);
    const middle = [...el.querySelectorAll<HTMLButtonElement>('[data-testid="event-row"] button')][1];
    assert.ok(middle);
    const dialog = await openMiddleSheet(middle);
    await SharedReact.act(() => {
      const target = dialog.querySelector("button") ?? dialog;
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    assert.equal(document.querySelector("[role=\x27dialog\x27]"), null);
    await waitForFocus(middle, "Escape must restore focus to middle row Details button");

    const reopened = await openMiddleSheet(middle);
    const close = [...reopened.querySelectorAll("button")].find((b) => /Close|Закрыть/.test(b.textContent));
    assert.ok(close);
    await SharedReact.act(() => {
      close.click();
    });
    assert.equal(document.querySelector("[role=\x27dialog\x27]"), null);
    await waitForFocus(middle, "Close button must restore focus to middle row Details button");
  } finally {
    el?.remove();
  }
});
