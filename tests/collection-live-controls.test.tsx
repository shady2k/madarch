import assert from "node:assert/strict";
import { afterEach, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  staticCollection,
  type UiButtonProps,
  type UiComponentContext,
  type UiCollectionViewProps,
} from "../packages/contracts/ui/src/index.ts";
import ButtonComponent from "../plugins/ui/button/src/browser.tsx";
import CollectionViewComponent from "../plugins/ui/collection-view/src/browser.tsx";
import SegmentedChoiceComponent from "../plugins/ui/segmented-choice/src/browser.tsx";

if (typeof document === "undefined") GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    act(() => {
      root.unmount();
    });
  }
  document.body.innerHTML = "";
});

function context(): UiComponentContext {
  const ctx: UiComponentContext = {
    instanceId: "live-root",
    componentId: "ui.collection-view",
    operations: [],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: (id) => {
      const component =
        id === "ui.button" ? ButtonComponent : id === "ui.segmented-choice" ? SegmentedChoiceComponent : undefined;
      if (!component) return (() => null) as never;
      return ((props: NonNullable<UiComponentContext["props"]>) =>
        createElement(component as never, {
          context: { ...ctx, componentId: id, props } as never,
          props: props as UiButtonProps,
        })) as never;
    },
  };
  return ctx;
}

function base(): UiCollectionViewProps {
  const collection = staticCollection({ entityKind: "page", id: "events" }, [], [], "title");
  return { ...collection, hideChrome: true, empty: { title: "No events yet" } };
}

function mount(props: UiCollectionViewProps): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(createElement(CollectionViewComponent, { context: context(), props }));
  });
  return host;
}

test("collection view stays unchanged when live controls are not requested", () => {
  const host = mount(base());
  assert.equal(host.querySelector('[data-testid="live-stream-toggle"]'), null);
  assert.equal(host.querySelector('[data-testid="live-buffer-bar"]'), null);
});

test("live toggle renders labels, reflects mode and reports only real changes", () => {
  const changes: string[] = [];
  const host = mount({
    ...base(),
    "live-stream": "paused",
    "live-label-live": "On air",
    "live-label-paused": "Pause",
    onLiveModeChange: (mode) => changes.push(mode),
  });
  const toggle = host.querySelector('[data-testid="live-stream-toggle"]');
  assert.ok(toggle);
  assert.equal(toggle.getAttribute("aria-label"), "Live updates");
  const live = host.querySelector('[data-testid="live-stream-live"]') as HTMLButtonElement;
  const paused = host.querySelector('[data-testid="live-stream-paused"]') as HTMLButtonElement;
  assert.equal(live.textContent, "On air");
  assert.equal(paused.textContent, "Pause");
  assert.equal(live.getAttribute("data-state"), "off");
  assert.equal(paused.getAttribute("data-state"), "on");
  act(() => {
    paused.click();
  });
  assert.deepEqual(changes, []);
  act(() => {
    live.click();
  });
  assert.deepEqual(changes, ["live"]);
});

test("live segment shows the success dot only while live is active", () => {
  const live = mount({ ...base(), liveStream: "live" });
  assert.ok(live.querySelector('[data-testid="live-stream-dot"]'));
  const paused = mount({ ...base(), liveStream: "paused" });
  assert.equal(paused.querySelector('[data-testid="live-stream-dot"]'), null);
});

test("buffer bar renders count, custom message and flushes through the callback", () => {
  let flushed = 0;
  const host = mount({
    ...base(),
    liveStream: "paused",
    liveBuffer: "scroll",
    liveBufferCount: 3,
    liveBufferMessage: "+{{count}} new events",
    liveBufferAction: "Show and resume",
    onLiveFlush: () => {
      flushed += 1;
    },
  });
  const bar = host.querySelector('[data-testid="live-buffer-bar"]');
  assert.ok(bar);
  assert.equal(bar.getAttribute("data-live-buffer"), "scroll");
  assert.equal(host.querySelector('[data-testid="live-buffer-count"]')?.textContent, "+3 new events");
  const action = host.querySelector('[data-testid="live-buffer-action"]') as HTMLButtonElement;
  assert.equal(action.textContent, "Show and resume");
  act(() => {
    action.click();
  });
  assert.equal(flushed, 1);
  const fallback = mount({ ...base(), liveStream: "paused", liveBuffer: "paused", liveBufferCount: 2 });
  assert.equal(fallback.querySelector('[data-testid="live-buffer-count"]')?.textContent, "+2 new");
});
