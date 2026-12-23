import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { hashHref, record, type UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import { workspaceUiPlugins } from "../apps/madarch/src/web-plugins.ts";
import { trackerUi } from "../plugins/view/tracker/src/index.ts";
import MilestoneWorkExtension from "../plugins/view/tracker/src/work.tsx";
import ObjectPage from "../plugins/view/object-page/src/browser.tsx";
import Collection from "../plugins/view/collection/src/browser.tsx";
import RelationsView from "../plugins/view/relations/src/browser.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import Header from "../plugins/ui/page-header/src/browser.tsx";
import Breadcrumb from "../plugins/ui/breadcrumb/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import Charts from "../plugins/ui/charts/src/browser.tsx";
import Table from "../plugins/ui/table/src/browser.tsx";
import Filter from "../plugins/ui/filter-bar/src/browser.tsx";
import Input from "../plugins/ui/input/src/browser.tsx";
import Disclosure from "../plugins/ui/disclosure/src/browser.tsx";
import Definitions from "../plugins/ui/definition-list/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

const milestone = "milestone-1";
const rows = Array.from({ length: 16 }, (_, index) => ({
  id: `tsk-${String(index)}`,
  title: `Task ${String(index)}`,
  entityType: "task",
  status: index < 7 ? "done" : "open",
}));
const extra = {
  rule: [{ id: "rule-1", title: "Rule" }],
  component: [{ id: "cmp-1", title: "Component" }],
  diagram: [{ id: "dgm-1", title: "Diagram" }],
  "open-question": [{ id: "custom-record", title: "Question" }],
};
const other = Object.values(extra)
  .flat()
  .map(({ id }) => id);
const incoming = [...rows.map(({ id }) => id), ...other].map((fromId) => ({
  id: `relation-${fromId}`,
  active: true,
  relationType: "partOf",
  fromId,
  toId: milestone,
}));
const registry = {
  "view.collection": Collection,
  "view.relations": RelationsView,
  "view.tracker.milestone-work": MilestoneWorkExtension,
  "ui.tabs": Tabs,
  "ui.page-header": Header,
  "ui.breadcrumb": Breadcrumb,
  "ui.button": Button,
  "ui.badge": Badge,
  "ui.card": Card,
  "ui.charts": Charts,
  "ui.table": Table,
  "ui.filter-bar": Filter,
  "ui.input": Input,
  "ui.disclosure": Disclosure,
  "ui.definition-list": Definitions,
};

const operations: UiComponentContext["operations"] = ["milestone", "task", ...Object.keys(extra)].flatMap((type) => [
  { name: `${type}.get`, owner: type, description: "" },
  {
    name: `${type}.list`,
    owner: type,
    entityKind: type === "task" ? "work.task" : type,
    description: `About ${type}`,
    collection: {
      label: type,
      space: "Work",
      columns: ["title", "status"],
      detail: {
        operation: `${type}.get`,
        inputField: "id",
        idField: "id",
        entityField: "entity",
        incomingField: "incoming",
        outgoingField: "outgoing",
      },
    },
  },
]);
function respondExtra(operation: string, id: unknown) {
  const extraGet = Object.entries(extra).find(([type]) => operation === type + ".get")?.[1];
  if (extraGet) return { entity: extraGet.find((row) => row.id === id) ?? null };
  const items = Object.entries(extra).find(([type]) => operation === type + ".list")?.[1] ?? [];
  return { items, total: items.length };
}
function respond(operation: string, input: unknown) {
  const id = record(input)?.id;
  if (operation === "milestone.get")
    return {
      entity: { title: "Ship work", status: "active", criterion: "- Verify build\n- Verify tests" },
      incoming,
    };
  if (operation === "task.list") return taskPage(input);
  if (operation === "task.get") return { entity: rows.find((row) => row.id === id) };
  return respondExtra(operation, id);
}

function taskPage(input: unknown) {
  if (!record(input)?.partOf) return { items: rows, total: rows.length };
  assert.equal(record(input)?.partOf, milestone);
  return {
    items: [...rows, ...other.map((id) => ({ id, entityType: "rule", status: "done" }))],
    total: incoming.length,
  };
}

const trackerModules = (() => {
  const plugin = workspaceUiPlugins().plugins.find((p) => p.manifest.id === trackerUi.name);
  if (!plugin) throw new Error("Missing tracker plugin");
  let modules: unknown;
  void plugin.setup({ provide: (_t, v) => (modules = v) } as Parameters<typeof plugin.setup>[0]);
  return (Array.isArray(modules) ? modules : [modules]) as readonly Record<string, unknown>[];
})();

const objectExtensions = trackerModules
  .filter(
    (
      m,
    ): m is {
      slot: "object-extension";
      extensionId: string;
      extension: NonNullable<UiComponentContext["objectExtensions"]>[number]["extension"];
    } => m.slot === "object-extension",
  )
  .map(({ extensionId, extension }) => ({ extensionId, extension }));

const PAGES = (
  [
    ["collection", 2],
    ["object", 3],
  ] as const
).map(([pageId, arity]) => ({
  pageId,
  href: "#collection",
  page: { id: pageId, route: { prefix: "collection", arity }, nodes: [] },
}));
function context(): UiComponentContext {
  const regMap = new Map(
    Object.entries(registry).map(([name, render]) => [name, { render, framework: "react" as const }]),
  );
  const lookup = createComponentLookup(regMap);
  const ctx: UiComponentContext = {
    instanceId: "milestone",
    componentId: "view.object-page",
    signal: new AbortController().signal,
    component: lookup,
    pages: PAGES,
    operations,
    invoke: (operation, input) => Promise.resolve(respond(operation, input)),
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    discoveryCurrent: true,
    hasReactComponent: (id) => regMap.has(id),
    objectExtensions,
    renderObjectExtension: (node, objectCard, instanceId) => {
      const entry = regMap.get(node.componentId);
      if (!entry) return null;
      return SharedReact.createElement(entry.render as never, {
        key: instanceId,
        context: { ...ctx, instanceId, componentId: node.componentId, objectCard, props: node.props },
        props: node.props,
      }) as unknown as ReturnType<ReturnType<UiComponentContext["component"]>>;
    },
  };
  return ctx;
}

async function render(root: HTMLElement, href: string) {
  await SharedReact.act(() => {
    history.replaceState(null, "", href);
    root.replaceChildren(mountReactComponent(ObjectPage, context()));
  });
}
function tab(root: HTMLElement, title: string) {
  const element = [...root.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) => el.textContent === title);
  assert.ok(element, title);
  return SharedReact.act(() => {
    element.click();
  });
}

void test("milestone counts only tasks, links related titles and returns to the filtered table", async () => {
  const root = document.createElement("main");
  document.body.append(root);
  const previous = location.href;
  try {
    await render(root, hashHref("collection", "milestone.list", milestone) + "?facet.status=done");
    await verifyMilestone(root);
    const task = root.querySelector<HTMLAnchorElement>('a[href="#collection/task.list/tsk-0"]');
    assert.ok(task);
    await SharedReact.act(() => {
      task.click();
    });
    const taskHref = location.hash;
    assert.match(taskHref, /^#collection\/task\.list\/tsk-0\?return=/);
    await render(root, taskHref);
    const back = root.querySelector<HTMLAnchorElement>('a[href^="#collection/milestone.list/milestone-1?"]');
    assert.ok(back);
    assert.match(back.hash, /facet.status=done/);
    await render(root, back.hash);
    assert.equal(root.querySelectorAll("tbody tr").length, 7);
  } finally {
    history.replaceState(null, "", previous);
    root.remove();
  }
});

async function verifyMilestone(root: HTMLElement) {
  assert.equal(root.querySelector("h1")?.textContent, "Ship work");
  assert.equal(root.querySelectorAll('[role="tablist"]').length, 1);
  assert.match(root.textContent, /7 of 16 tasks done/);
  assert.match(root.textContent, /Completion criteria · 2/);
  assert.equal(root.querySelectorAll(".ui-disclosure .ui-card-reading li").length, 2);
  const progress = root.querySelector('[role="progressbar"]');
  assert.ok(progress);
  assert.equal(progress.getAttribute("aria-valuenow"), "44");
  assert.equal(root.querySelector('[data-part="strip"]'), null);
  assert.equal(root.querySelectorAll("tbody tr").length, 7);
  await tab(root, "Overview");
  assert.equal(root.querySelectorAll('ul li a[href^="#collection/"]').length, 20);
  assert.equal(root.querySelector('a[href="#collection/task.list/tsk-0"]')?.textContent, "Task 0");
  for (const [type, records] of Object.entries(extra)) {
    const [row] = records;
    assert.ok(row);
    const path = hashHref("collection", type + ".list", row.id);
    assert.equal(root.querySelector(`a[href="${path}"]`)?.textContent, row.title);
  }
  await tab(root, "Work progress");
}
