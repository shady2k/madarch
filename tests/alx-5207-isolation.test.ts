import "./dom.ts";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { hashHref, type UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup, UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Breadcrumb from "../plugins/ui/breadcrumb/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import Definitions from "../plugins/ui/definition-list/src/browser.tsx";
import Icon from "../plugins/ui/icon/src/browser.tsx";
import PageHeader from "../plugins/ui/page-header/src/browser.tsx";
import Sheet from "../plugins/ui/sheet/src/browser.tsx";
import { createShell, shellUi } from "../plugins/ui/shell/src/index.ts";
import { OpenPageTabs } from "../plugins/ui/shell/src/page-tabs.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import { createCollection, collectionUi } from "../plugins/view/collection/src/index.ts";
import ObjectPageView from "../plugins/view/object-page/src/browser.tsx";
import { createObjectPage, objectPageUi } from "../plugins/view/object-page/src/index.ts";
import Relations from "../plugins/view/relations/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = __modules["react-dom/client"] as typeof import("react-dom/client");
const PREFETCH_KEY = "madarch.prefetched-object";
const stub = () => null;
const UI_COMPONENTS = {
  "ui.alert": Alert,
  "ui.badge": Badge,
  "ui.breadcrumb": Breadcrumb,
  "ui.button": Button,
  "ui.card": Card,
  "ui.choice-menu": stub,
  "ui.definition-list": Definitions,
  "ui.icon": Icon,
  "ui.input": stub,
  "ui.page-header": PageHeader,
  "ui.search": stub,
  "ui.sheet": Sheet,
  "ui.space-switcher": stub,
  "ui.tabs": Tabs,
  "nav.sidebar": stub,
  "view.object": ObjectPageView,
  "view.relations": Relations,
} as const;
const LOOKUP = createComponentLookup(
  new Map(Object.entries(UI_COMPONENTS).map(([id, render]) => [id, { render, framework: "react" as const }])),
);
const TASK_LIST_OP: UiComponentContext["operations"][number] = {
  name: "task.list",
  owner: "task",
  description: "Tasks",
  collection: {
    label: "Tasks",
    space: "Work",
    columns: ["title"],
    detail: { operation: "task.get", inputField: "id", idField: "id", entityField: "entity" },
  },
};
const TASK_GET_OP = { name: "task.get", owner: "task", description: "Task" };
const flush = () => new Promise<void>((r) => void setTimeout(r, 0));
const makeCtx = (
  operations: UiComponentContext["operations"],
  invoke: UiComponentContext["invoke"],
): UiComponentContext => ({
  instanceId: "test",
  componentId: "view.object",
  route: ["collection", "task.list", "t-1"],
  signal: new AbortController().signal,
  component: LOOKUP,
  operations,
  invoke,
  renderBlock: () => document.createElement("div"),
  renderComponent: () => Promise.resolve(document.createElement("div")),
});
function mountObjectHost(t: TestContext) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  t.after(() => {
    void SharedReact.act(() => {
      root.unmount();
    });
    sessionStorage.clear();
    host.remove();
  });
  return {
    host,
    render: (ctx: UiComponentContext) =>
      SharedReact.act(async () => {
        const el = SharedReact.createElement(ObjectPageView, { context: ctx });
        root.render(SharedReact.createElement(UiRuntimeContext.Provider, { value: ctx }, el));
        await flush();
      }),
  };
}
const seedPrefetch = (title: string) => {
  sessionStorage.setItem(
    PREFETCH_KEY,
    JSON.stringify({ operation: "task.get", id: "t-1", response: { entity: { id: "t-1", title } } }),
  );
};
function assertObjectAlert(host: HTMLElement, expected: RegExp): void {
  assert.equal(host.querySelector(".ui-component-error"), null);
  const alert = host.querySelector(".ui-alert");
  assert.ok(alert, "expected standard ui.alert");
  assert.match(alert.textContent, expected);
}
void test("isolated setup/stop of collection, object-page, and shell leaves globals intact", async () => {
  const [beforeKeys, beforeWindow] = [Object.keys(globalThis).sort(), Object.keys(window).sort()];
  sessionStorage.clear();
  for (const [token, plugin] of [
    [collectionUi, createCollection()],
    [objectPageUi, createObjectPage()],
    [shellUi, createShell()],
  ] as const) {
    const kernel = createKernel({ plugins: [plugin], grants: { [token.name]: { read: [], provide: [token] } } });
    await kernel.start();
    await kernel.stop();
  }
  assert.deepEqual(Object.keys(globalThis).sort(), beforeKeys);
  assert.deepEqual(Object.keys(window).sort(), beforeWindow);
  assert.equal(sessionStorage.length, 0);
});
void test("object-page ignores sessionStorage prefetch and fetches via authorized operation", async (t) => {
  const { host, render } = mountObjectHost(t);
  seedPrefetch("Poisoned");
  let calls = 0;
  const ctx = makeCtx([TASK_LIST_OP, TASK_GET_OP], (op) => {
    if (op === "task.get") calls += 1;
    return Promise.resolve({ entity: { id: "t-1", title: "Authorized Task" }, outgoing: [], incoming: [] });
  });
  await render(ctx);
  assert.equal(calls, 1);
  assert.match(host.textContent, /Authorized Task/);
  assert.doesNotMatch(host.textContent, /Poisoned/);
});
void test("object-page fails closed without task.get and clears data on revocation", async (t) => {
  const { host, render } = mountObjectHost(t);
  seedPrefetch("Leaked");
  let calls = 0;
  const invoke: UiComponentContext["invoke"] = () => {
    calls += 1;
    return Promise.resolve({ entity: { id: "t-1", title: "Live Task" }, outgoing: [], incoming: [] });
  };
  await render(makeCtx([TASK_LIST_OP], invoke));
  assert.equal(calls, 0);
  assertObjectAlert(host, /This object is unavailable\./);
  assert.doesNotMatch(host.textContent, /Leaked/);
  await render(makeCtx([TASK_LIST_OP, TASK_GET_OP], invoke));
  assert.equal(calls, 1);
  assert.match(host.textContent, /Live Task/);
  await render(makeCtx([TASK_LIST_OP], invoke));
  assert.equal(calls, 1);
  assertObjectAlert(host, /This object is unavailable\./);
  assert.doesNotMatch(host.textContent, /Live Task/);
});
void test("object-page fails closed when descriptor is visible but provider is unavailable", async (t) => {
  const { host, render } = mountObjectHost(t);
  seedPrefetch("Poisoned");
  const okInvoke: UiComponentContext["invoke"] = () =>
    Promise.resolve({ entity: { id: "t-1", title: "Live Task" }, outgoing: [], incoming: [] });
  const unavailableInvoke: UiComponentContext["invoke"] = () => Promise.reject(new Error("Provider unavailable"));
  await render(makeCtx([TASK_LIST_OP, TASK_GET_OP], okInvoke));
  assert.match(host.textContent, /Live Task/);
  await render(makeCtx([TASK_LIST_OP, TASK_GET_OP], unavailableInvoke));
  assertObjectAlert(host, /Provider unavailable/);
  assert.doesNotMatch(host.textContent, /Live Task|Poisoned/);
});
void test("OpenPageTabs ignores inherited prototype keys in pageTitles", async (t) => {
  const root = document.createElement("div");
  document.body.append(root);
  t.after(() => {
    root.remove();
  });
  const route = ["collection", "task.list", "t-1"] as const;
  const pageTitles = Object.create({ [hashHref(...route)]: "Inherited" }) as Readonly<Record<string, string>>;
  const ctx = makeCtx([TASK_LIST_OP], () => Promise.resolve({}));
  await SharedReact.act(() => {
    const activePage = { pageId: "object", route, page: { id: "object", title: "Fallback", nodes: [] } };
    const Wrap = () => OpenPageTabs({ context: ctx, route, activePage, pageTitles });
    root.replaceChildren(mountReactComponent(Wrap, ctx));
  });
  assert.equal(root.querySelector('[role="tab"]')?.textContent, "Fallback · t-1");
});
