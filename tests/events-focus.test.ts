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
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import TableView from "../plugins/ui/table/src/browser.tsx";
import Skeleton from "../plugins/ui/skeleton/src/browser.tsx";
import PageHeader from "../plugins/ui/page-header/src/browser.tsx";
import Disclosure from "../plugins/ui/disclosure/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lookup = createComponentLookup(
  new Map([
    ["ui.badge", { render: BadgePlugin, framework: "react" }],
    ["ui.button", { render: ButtonPlugin, framework: "react" }],
    ["ui.icon", { render: IconPlugin, framework: "react" }],
    ["ui.collection-view", { render: CollectionView, framework: "react" }],
    ["ui.tabs", { render: TabsPlugin, framework: "react" }],
    ["ui.table", { render: TableView, framework: "react" }],
    ["ui.skeleton", { render: Skeleton, framework: "react" }],
    ["ui.page-loading", { render: Skeleton, framework: "react" }],
    ["ui.page-header", { render: PageHeader, framework: "react" }],
    ["ui.disclosure", { render: Disclosure, framework: "react" }],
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

void test("Embedded events expose direct focusable event links", async () => {
  let el: HTMLElement | undefined;
  try {
    await SharedReact.act(() => {
      el = mountFeed(FEED);
    });
    const link = el?.querySelector<HTMLAnchorElement>('[data-testid="event-row"] a[href="#events/e2"]');
    assert.ok(link);
    link.focus();
    assert.equal(document.activeElement, link);
    assert.match(link.textContent, /Middle event/);
  } finally {
    el?.remove();
  }
});
