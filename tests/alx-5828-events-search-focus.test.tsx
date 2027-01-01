import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { SharedReact } from "./ui-platform-widgets.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CollectionProjection from "../plugins/ui/collection-projection/src/browser.tsx";
import CollectionView from "../plugins/ui/collection-view/src/browser.tsx";
import DialogPlugin from "../plugins/ui/dialog/src/browser.tsx";
import Disclosure from "../plugins/ui/disclosure/src/browser.tsx";
import EventFeed from "../plugins/ui/event-feed/src/browser.tsx";
import FilterBarPlugin from "../plugins/ui/filter-bar/src/browser.tsx";
import Form from "../plugins/ui/form/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import PageLoadingPlugin from "../plugins/ui/page-loading/src/browser.tsx";
import SegmentedChoicePlugin from "../plugins/ui/segmented-choice/src/browser.tsx";
import TableView from "../plugins/ui/table/src/browser.tsx";
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import ViewDescriptionPlugin from "../plugins/ui/view-description/src/browser.tsx";
import ViewInspectorPlugin from "../plugins/ui/view-inspector/src/browser.tsx";
import ViewOptionsPlugin from "../plugins/ui/view-options/src/browser.tsx";
import ViewSelectorPlugin from "../plugins/ui/view-selector/src/browser.tsx";
import ViewToolsPlugin from "../plugins/ui/view-tools/src/browser.tsx";
import EventsView from "../plugins/page/logs/src/events.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lookup = createComponentLookup(
  new Map([
    ["ui.alert", { render: AlertPlugin, framework: "react" }],
    ["ui.badge", { render: BadgePlugin, framework: "react" }],
    ["ui.button", { render: ButtonPlugin, framework: "react" }],
    ["ui.collection-projection", { render: CollectionProjection, framework: "react" }],
    ["ui.collection-view", { render: CollectionView, framework: "react" }],
    ["ui.dialog", { render: DialogPlugin, framework: "react" }],
    ["ui.disclosure", { render: Disclosure, framework: "react" }],
    ["ui.event-feed", { render: EventFeed, framework: "react" }],
    ["ui.field-label", { render: Form, framework: "react" }],
    ["ui.filter-bar", { render: FilterBarPlugin, framework: "react" }],
    ["ui.icon", { render: IconPlugin, framework: "react" }],
    ["ui.input", { render: InputPlugin, framework: "react" }],
    ["ui.page-header", { render: PageHeaderPlugin, framework: "react" }],
    ["ui.page-loading", { render: PageLoadingPlugin, framework: "react" }],
    ["ui.segmented-choice", { render: SegmentedChoicePlugin, framework: "react" }],
    ["ui.table", { render: TableView, framework: "react" }],
    ["ui.tabs", { render: TabsPlugin, framework: "react" }],
    ["ui.view-description", { render: ViewDescriptionPlugin, framework: "react" }],
    ["ui.view-inspector", { render: ViewInspectorPlugin, framework: "react" }],
    ["ui.view-options", { render: ViewOptionsPlugin, framework: "react" }],
    ["ui.view-selector", { render: ViewSelectorPlugin, framework: "react" }],
    ["ui.view-tools", { render: ViewToolsPlugin, framework: "react" }],
  ]),
);

const sampleRow = (seq: number, summary: string) => ({
  seq,
  id: `ev-${String(seq)}`,
  workspaceId: "ws-1",
  topic: "entity.updated",
  entityType: "table",
  entityId: `tbl-${String(seq)}`,
  actor: "alice",
  summary,
  payload: {},
  occurredAt: "2027-01-01T10:00:00Z",
});

function setNativeValue(input: HTMLInputElement, value: string) {
  input.value = value;
  const propsKey = Object.keys(input).find((key) => key.startsWith("__reactProps$"));
  const props = propsKey
    ? (input as unknown as Record<string, { onChange?: (e: { target: HTMLInputElement }) => void }>)[propsKey]
    : undefined;
  if (props?.onChange) props.onChange({ target: input });
  else input.dispatchEvent(new Event("input", { bubbles: true }));
}

function makeDeferredInvoke() {
  const pending: Array<(v: unknown) => void> = [];
  const calls: Array<{ name: string; input: unknown }> = [];
  const invoke: UiComponentContext["invoke"] = (name, input) => {
    calls.push({ name, input });
    if (name === "events.catalog") {
      return Promise.resolve({
        items: [
          { topic: "entity.updated", owner: "system.graph", triggerable: true, locales: { en: { title: "Updated" } } },
        ],
      });
    }
    return new Promise((resolve) => {
      pending.push(resolve);
    });
  };
  return { invoke, pending, calls };
}

async function mountEvents(invoke: UiComponentContext["invoke"]) {
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = mountReactComponent(EventsView, {
      instanceId: "events-focus-test",
      componentId: "page.events",
      operations: [
        { name: "events.list", owner: "events-operations", description: "List events" },
        { name: "events.catalog", owner: "events-operations", description: "Event catalog" },
      ],
      invoke,
      signal: new AbortController().signal,
      renderBlock: () => document.createElement("div"),
      renderComponent: () => Promise.resolve(document.createElement("div")),
      component: lookup,
    });
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(el);
  return el;
}

async function typeAndWait(input: HTMLInputElement, value: string) {
  await SharedReact.act(async () => {
    setNativeValue(input, value);
    await Promise.resolve();
  });
  await SharedReact.act(async () => {
    await new Promise((r) => setTimeout(r, 250));
  });
  await SharedReact.act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
}

void test("EventsView keeps Collection mounted, preserves previous rows and input focus during search refetch", async () => {
  const { invoke, pending, calls } = makeDeferredInvoke();
  const el = await mountEvents(invoke);
  document.body.appendChild(el);
  try {
    assert.equal(
      el.querySelector('[data-testid="collection-view"]'),
      null,
      "initial load shows PageLoading instead of Collection",
    );
    await SharedReact.act(async () => {
      pending.shift()?.({ items: [sampleRow(1, "Alpha table")], total: 1 });
      await new Promise((r) => setTimeout(r, 20));
    });
    const input = el.querySelector<HTMLInputElement>('[data-testid="view-search-input"]');
    const collection = el.querySelector('[data-testid="collection-view"]');
    assert.ok(input && collection);
    input.focus();
    assert.equal(document.activeElement, input, "search input should be focused before typing");
    await typeAndWait(input, "Beta");
    assert.equal(el.querySelector('[data-testid="view-search-input"]'), input, "search input must not remount");
    assert.equal(el.querySelector('[data-testid="collection-view"]'), collection, "Collection must not remount");
    assert.equal(document.activeElement, input, "search input must keep focus");
    assert.ok(el.textContent.includes("Alpha table"), "previous rows should remain visible during refetch");
    assert.ok(pending.length >= 1, `debounced refetch should have started; calls=${JSON.stringify(calls)}`);
    await SharedReact.act(async () => {
      pending.shift()?.({ items: [sampleRow(2, "Beta table")], total: 1 });
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(el.textContent.includes("Beta table"));
  } finally {
    el.remove();
  }
});
