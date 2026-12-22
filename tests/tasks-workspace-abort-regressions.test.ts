import assert from "node:assert/strict";
import { test } from "node:test";
import { localization } from "../packages/contracts/i18n/src/index.ts";
import type { UiComponentContext, UiReactComponent, UiShellProps } from "../packages/contracts/ui/src/index.ts";
import { hashHref } from "../packages/contracts/ui/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { createComponentLookup, UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { WorkspaceApp } from "../plugins/interface/web/src/workspace-app.tsx";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import CollectionView from "../plugins/view/collection/src/browser.tsx";
import { BOTH_OPS, makeCtx, TASKS, withEnv } from "./collection-doop-fixture.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

const { createRoot } = __modules["react-dom/client"] as typeof import("react-dom/client");
const ALERT_LOOKUP = createComponentLookup(
  new Map([["ui.alert", { render: AlertPlugin, framework: "react" as const }]]),
);
const flush = async (turns = 6) => {
  for (let i = 0; i < turns; i += 1) {
    await new Promise<void>((resolve) => {
      queueMicrotask(resolve);
    });
  }
};

function withAlert(ctx: UiComponentContext): UiComponentContext {
  return {
    ...ctx,
    component: <P extends object = Readonly<Record<string, unknown>>>(id: string) =>
      id === "ui.alert" ? ALERT_LOOKUP<P>(id) : ctx.component<P>(id),
  };
}

function makeWorkspaceCollectionSlots(base: UiComponentContext) {
  const h = SharedReact.createElement;
  const Shell: UiReactComponent<UiShellProps> = ({ props }) => h("div", null, props?.children);
  const WrappedCollection: UiReactComponent = ({ context }) => {
    const ctx = withAlert({ ...context, component: base.component });
    return h(UiRuntimeContext.Provider, { value: ctx }, h(CollectionView, { context: ctx }));
  };
  return loadSlots([
    {
      slot: "component",
      version: "1.0.0",
      url: "/ui/s.js",
      componentId: "ui.shell",
      framework: "react",
      render: Shell,
    },
    {
      slot: "component",
      version: "1.0.0",
      url: "/ui/c.js",
      componentId: "view.collection",
      framework: "react",
      render: WrappedCollection,
    },
    {
      slot: "page",
      version: "1.0.0",
      url: "/ui/p.js",
      pageId: "collection",
      page: {
        id: "collection",
        title: "Collection",
        route: { prefix: "collection" },
        nodes: [{ instanceId: "col-main", componentId: "view.collection" }],
      },
    },
  ]);
}

function pendingAbortResponse(signal: AbortSignal | null | undefined, onAbort: () => void): Promise<Response> {
  return new Promise<Response>((_, reject) => {
    signal?.addEventListener("abort", () => {
      onAbort();
      reject(new DOMException("signal is aborted without reason", "AbortError"));
    });
  });
}

const requestUrl = (input: string | URL | Request): string =>
  typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

function stubInFlightListFetch(schema: unknown) {
  const state = { inFlight: 0, aborted: 0, resolved: 0, allowResolve: false };
  const handle = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = requestUrl(input);
    if (url.includes("/api/operations?include=descriptors")) return Promise.resolve(Response.json(BOTH_OPS));
    if (url.includes("name=task.schema")) return Promise.resolve(Response.json({ value: schema }));
    if (!url.includes("name=task.list")) return Promise.resolve(Response.json({ value: {} }));
    if (!state.allowResolve) {
      state.inFlight += 1;
      return pendingAbortResponse(init?.signal, () => {
        state.aborted += 1;
      });
    }
    assert.equal(init?.signal?.aborted, false);
    state.resolved += 1;
    return Promise.resolve(Response.json({ value: { items: TASKS, total: TASKS.length } }));
  };
  return { state, fetch: handle as unknown as typeof fetch };
}

void test("WorkspaceApp language switch while task.list is in flight retries with a fresh signal", () =>
  withEnv(true, async (root) => {
    const base = makeCtx(BOTH_OPS);
    const schema = await base.invoke("task.schema", {}, new AbortController().signal);
    const origFetch = globalThis.fetch;
    const stub = stubInFlightListFetch(schema);
    globalThis.fetch = stub.fetch;
    history.replaceState(null, "", hashHref("collection", "task.list"));
    const mounted = createRoot(root);
    try {
      await SharedReact.act(async () => {
        mounted.render(
          SharedReact.createElement(WorkspaceApp, {
            slots: makeWorkspaceCollectionSlots(base),
            rootComponentId: "ui.shell",
          }),
        );
        await flush();
      });
      assert.ok(stub.state.inFlight >= 1);
      assert.equal(root.querySelector('[data-testid="collection-count"]'), null);
      stub.state.allowResolve = true;
      await SharedReact.act(async () => {
        localization()?.select("en");
        await flush();
      });
      assert.ok(stub.state.aborted >= 1);
      assert.ok(stub.state.resolved >= 1);
      assert.equal(root.querySelector('[role="alert"]')?.textContent ?? null, null);
      assert.equal(root.querySelector('[data-testid="collection-count"]')?.textContent, String(TASKS.length));
      assert.equal(root.querySelectorAll("section h3").length, 2);
    } finally {
      await SharedReact.act(() => {
        mounted.unmount();
      });
      globalThis.fetch = origFetch;
    }
  }));
