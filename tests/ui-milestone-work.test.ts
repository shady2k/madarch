import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { hashHref, record, type UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import ObjectPage from "../plugins/view/object-page/src/browser.tsx";
import Collection from "../plugins/view/collection/src/browser.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import Header from "../plugins/ui/page-header/src/browser.tsx";
import Breadcrumb from "../plugins/ui/breadcrumb/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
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
const other = ["rule-1", "rule-2", "open-question-1", "open-question-2"];
const incoming = [...rows.map(({ id }) => id), ...other].map((fromId) => ({
  id: `relation-${fromId}`,
  active: true,
  relationType: "partOf",
  fromId,
  toId: milestone,
}));
const registry = {
  "view.collection": Collection,
  "ui.tabs": Tabs,
  "ui.page-header": Header,
  "ui.breadcrumb": Breadcrumb,
  "ui.button": Button,
  "ui.badge": Badge,
  "ui.card": Card,
  "ui.table": Table,
  "ui.filter-bar": Filter,
  "ui.input": Input,
  "ui.disclosure": Disclosure,
  "ui.definition-list": Definitions,
};

const operations: UiComponentContext["operations"] = ["milestone", "task", "rule", "open-question"].flatMap((type) => [
  { name: `${type}.get`, owner: type, description: "" },
  {
    name: `${type}.list`,
    owner: type,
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
function respond(operation: string, input: unknown) {
  const id = record(input)?.id;
  if (operation === "milestone.get")
    return { entity: { title: "Ship work", criterion: "Verify the completed work." }, incoming };
  if (operation === "task.list") {
    assert.equal(record(input)?.partOf, milestone);
    return {
      items: [...rows, ...other.map((id) => ({ id, entityType: "rule", status: "done" }))],
      total: incoming.length,
    };
  }
  return { entity: rows.find((row) => row.id === id) ?? { title: "Related note" } };
}

function context(): UiComponentContext {
  return {
    instanceId: "milestone",
    componentId: "view.object-page",
    signal: new AbortController().signal,
    component: createComponentLookup(
      new Map(Object.entries(registry).map(([name, render]) => [name, { render, framework: "react" }])),
    ),
    operations,
    invoke: (operation, input) => Promise.resolve(respond(operation, input)),
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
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
    assert.match(taskHref, /^#collection\/task.list\/tsk-0\?return=/);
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
  assert.match(root.textContent, /7 of 16 tasks done/);
  assert.match(root.textContent, /Completion criteria/);
  assert.equal(root.querySelectorAll("tbody tr").length, 7);
  await tab(root, "About the type");
  assert.match(root.textContent, /About milestone/);
  await tab(root, "Records");
  await tab(root, "Relations 20");
  assert.equal(root.querySelector('a[href="#collection/task.list/tsk-0"]')?.textContent, "Task 0");
  await tab(root, "Work progress");
}
