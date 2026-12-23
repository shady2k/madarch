import "./dom.ts";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { hashHref, type UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { createVersionBus } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { WorkspaceApp } from "../plugins/interface/web/src/workspace-app.tsx";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Breadcrumb from "../plugins/ui/breadcrumb/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import Definitions from "../plugins/ui/definition-list/src/browser.tsx";
import Icon from "../plugins/ui/icon/src/browser.tsx";
import PageHeader from "../plugins/ui/page-header/src/browser.tsx";
import Sheet from "../plugins/ui/sheet/src/browser.tsx";
import Shell from "../plugins/ui/shell/src/browser.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import ObjectPageView from "../plugins/view/object-page/src/browser.tsx";
import Relations from "../plugins/view/relations/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = __modules["react-dom/client"] as typeof import("react-dom/client");
const PAGE_TITLE_EVENT = "madarch:page-title";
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
  "ui.shell": Shell,
  "ui.space-switcher": stub,
  "ui.tabs": Tabs,
  "nav.sidebar": stub,
  "view.object": ObjectPageView,
  "view.relations": Relations,
} as const;
const TASK_LIST_OP: UiComponentContext["operations"][number] = {
  name: "task.list",
  owner: "task",
  description: "Tasks",
  collection: {
    label: "Tasks",
    space: "Work",
    columns: ["title"],
    schemaOperation: "task.schema",
    detail: { operation: "task.get", inputField: "id", idField: "id", entityField: "entity" },
  },
};
const TASK_GET_OP = { name: "task.get", owner: "task", description: "Task" };
const TASK_SCHEMA_OP = { name: "task.schema", owner: "task", description: "Schema" };
const TASK_UPDATE_OP = { name: "task.update", owner: "task", description: "Update" };
const FULL_OPS = [TASK_LIST_OP, TASK_GET_OP, TASK_SCHEMA_OP, TASK_UPDATE_OP];
const flush = () => new Promise<void>((r) => void setTimeout(r, 0));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function createTestSlots() {
  const objPage = {
    id: "object",
    title: "Object",
    route: { prefix: "collection", arity: 3 },
    nodes: [{ componentId: "view.object", instanceId: "object-main" }],
  };
  return loadSlots([
    { slot: "page", version: "1.0.0", url: "/ui/p0.js", pageId: "object", page: objPage },
    ...Object.entries(UI_COMPONENTS).map(([componentId, render], i) => ({
      slot: "component" as const,
      version: "1.0.0",
      framework: "react" as const,
      url: `/ui/${String(i)}.js`,
      componentId,
      render,
    })),
  ]);
}
const mountRoot = (root: ReturnType<typeof createRoot>, access: ReturnType<typeof createVersionBus>) =>
  SharedReact.act(async () => {
    root.render(
      SharedReact.createElement(WorkspaceApp, { slots: createTestSlots(), access, rootComponentId: "ui.shell" }),
    );
    await flush();
    await flush();
  });
function mountApp(t: TestContext, initialHash: string, onFetch: typeof fetch) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const [previousHash, originalFetch, access] = [location.hash, globalThis.fetch, createVersionBus()];
  let windowEvents = 0;
  const onTitleEvent = () => {
    windowEvents += 1;
  };
  window.addEventListener(PAGE_TITLE_EVENT, onTitleEvent);
  t.after(() => {
    void SharedReact.act(() => {
      root.unmount();
    });
    window.removeEventListener(PAGE_TITLE_EVENT, onTitleEvent);
    globalThis.fetch = originalFetch;
    location.hash = previousHash || "#";
    sessionStorage.clear();
    host.remove();
  });
  globalThis.fetch = onFetch;
  location.hash = initialHash;
  const navigate = (hash: string) =>
    SharedReact.act(async () => {
      location.hash = hash;
      window.dispatchEvent(new Event("hashchange"));
      await flush();
      await flush();
    });
  return { host, access, windowEvents: () => windowEvents, start: () => mountRoot(root, access), navigate };
}
const tabLabels = (host: HTMLElement) =>
  [...host.querySelectorAll('[aria-label="Pages"] [role="tab"]')].map((node) => node.textContent.trim());
const editButton = (host: HTMLElement) =>
  [...host.querySelectorAll("button")].find((btn) => btn.textContent.trim() === "Edit");
const mainText = (host: HTMLElement) => host.querySelector("main")?.textContent ?? "";
function assertUnavailableAlert(host: HTMLElement) {
  assert.equal(host.querySelector("main .ui-component-error"), null);
  const alert = host.querySelector("main .ui-alert");
  assert.ok(alert, "expected standard ui.alert");
  assert.match(alert.textContent, /This object is unavailable\./);
}
function taskResponse(raw: string, titles: Readonly<Record<string, string>>, counts: { get: number; schema: number }) {
  const url = new URL(raw, "http://localhost");
  const name = url.searchParams.get("name");
  if (name === "task.schema") {
    counts.schema += 1;
    return Promise.resolve(Response.json({ value: { fields: ["title"] } }));
  }
  if (name === "task.get") {
    counts.get += 1;
    const id = url.searchParams.get("id") ?? "";
    const title = id && titles[id] ? titles[id] : "Scoped Title";
    return Promise.resolve(Response.json({ value: { entity: { id, title }, outgoing: [], incoming: [] } }));
  }
  return Promise.resolve(Response.json({ value: {} }));
}
void test("WorkspaceApp updates OpenPageTabs via UI contract without window events or refetch", async (t) => {
  const counts = { get: 0, schema: 0 };
  const onFetch = ((input: string | URL | Request) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (new URL(raw, "http://localhost").pathname === "/api/operations") {
      return Promise.resolve(Response.json([TASK_LIST_OP, TASK_GET_OP]));
    }
    return taskResponse(raw, { "t-1": "Scoped Title" }, counts);
  }) as typeof fetch;
  const app = mountApp(t, hashHref("collection", "task.list", "t-1"), onFetch);
  await app.start();
  assert.deepEqual(tabLabels(app.host), ["Scoped Title"]);
  assert.equal(app.windowEvents(), 0);
  assert.equal(counts.get, 1);
  assert.equal(sessionStorage.length, 0);
});
void test("WorkspaceApp hides card data and resets active/inactive tab titles across delayed revocation", async (t) => {
  const counts = { get: 0, schema: 0 };
  const pendingDiscovery = deferred<Response>();
  let discoveryCalls = 0;
  const titles = { "t-1": "First Task", "t-2": "Second Task" };
  const onFetch = ((input: string | URL | Request, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, "http://localhost");
    if (url.pathname === "/api/operations") {
      discoveryCalls += 1;
      return discoveryCalls === 1 ? Promise.resolve(Response.json(FULL_OPS)) : pendingDiscovery.promise;
    }
    const id = typeof init?.body === "string" ? (JSON.parse(init.body) as { id?: string }).id : undefined;
    if (id) url.searchParams.set("id", id);
    return taskResponse(url.toString(), titles, counts);
  }) as typeof fetch;
  const app = mountApp(t, hashHref("collection", "task.list", "t-1"), onFetch);
  await verifyDelayedRevocation(app, pendingDiscovery, counts);
});
async function verifyDelayedRevocation(
  app: ReturnType<typeof mountApp>,
  pendingDiscovery: ReturnType<typeof deferred<Response>>,
  counts: { get: number; schema: number },
) {
  await app.start();
  await app.navigate(hashHref("collection", "task.list", "t-2"));
  assert.match(mainText(app.host), /Second Task/);
  assert.ok(editButton(app.host), "expected schema-gated Edit button");
  assert.deepEqual(tabLabels(app.host), ["First Task", "Second Task"]);
  const before = { ...counts };
  await SharedReact.act(async () => {
    app.access.bump();
    await flush();
  });
  assert.doesNotMatch(mainText(app.host), /Second Task/);
  assert.equal(editButton(app.host), undefined);
  assert.deepEqual(counts, before);
  assert.deepEqual(tabLabels(app.host), ["Object · t-1", "Object · t-2"]);
  await SharedReact.act(async () => {
    pendingDiscovery.resolve(Response.json([TASK_LIST_OP]));
    await flush();
    await flush();
  });
  assertUnavailableAlert(app.host);
  assert.doesNotMatch(mainText(app.host), /Second Task/);
  assert.equal(editButton(app.host), undefined);
  assert.deepEqual(tabLabels(app.host), ["Object · t-1", "Object · t-2"]);
  await app.navigate(hashHref("collection", "task.list", "t-1"));
  assertUnavailableAlert(app.host);
  assert.doesNotMatch(mainText(app.host), /First Task/);
  assert.deepEqual(counts, before);
  assert.equal(app.windowEvents(), 0);
  assert.equal(sessionStorage.length, 0);
}
