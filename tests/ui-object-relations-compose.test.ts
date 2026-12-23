import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { loadSlots, type BrowserContribution } from "../plugins/interface/web/src/slots.ts";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Breadcrumb from "../plugins/ui/breadcrumb/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import DefinitionList from "../plugins/ui/definition-list/src/browser.tsx";
import Disclosure from "../plugins/ui/disclosure/src/browser.tsx";
import Icon from "../plugins/ui/icon/src/browser.tsx";
import PageHeader from "../plugins/ui/page-header/src/browser.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import ObjectPageView from "../plugins/view/object-page/src/browser.tsx";
import RelationsView from "../plugins/view/relations/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BASE_COMPONENTS: readonly (readonly [string, unknown])[] = [
  ["ui.alert", Alert],
  ["ui.badge", Badge],
  ["ui.breadcrumb", Breadcrumb],
  ["ui.button", Button],
  ["ui.card", Card],
  ["ui.definition-list", DefinitionList],
  ["ui.disclosure", Disclosure],
  ["ui.icon", Icon],
  ["ui.page-header", PageHeader],
  ["ui.tabs", Tabs],
  ["view.object-page", ObjectPageView],
];

const toContribution = (componentId: string, render: unknown): BrowserContribution => ({
  slot: "component",
  version: "1.0.0",
  url: `/${componentId}.js`,
  componentId,
  framework: "react",
  render: render as UiReactComponent,
});

const OPS: readonly OperationDescriptor[] = [
  {
    name: "task.list",
    owner: "task",
    entityKind: "work.task",
    description: "Tasks",
    collection: {
      space: "Entities",
      label: "Tasks",
      columns: ["title"],
      titleField: "title",
      detail: {
        operation: "task.get",
        idField: "id",
        inputField: "id",
        entityField: "entity",
        titleField: "title",
        outgoingField: "outgoing",
        incomingField: "incoming",
      },
    },
  },
  { name: "task.get", owner: "task", description: "Get task" },
];

const SOURCE_ENTITY = { id: "task-1", title: "Source Task" };
const TARGET_ENTITY = { id: "task-2", title: "Target Task Title" };
const OUTGOING = [{ id: "rel-1", relationType: "blocks", fromId: "task-1", toId: "task-2" }];

function invokeTask(name: string, input?: unknown): Promise<unknown> {
  if (name === "task.get") {
    const id = (input as { readonly id?: string } | undefined)?.id;
    if (id === "task-1") return Promise.resolve({ entity: SOURCE_ENTITY, outgoing: OUTGOING, incoming: [] });
    if (id === "task-2") return Promise.resolve({ entity: TARGET_ENTITY, outgoing: [], incoming: [] });
  }
  return Promise.resolve(undefined);
}

async function renderObjectViaCompose(withRelations: boolean): Promise<{
  readonly host: HTMLElement;
  readonly cleanup: () => void;
}> {
  const contributions = [
    ...BASE_COMPONENTS.map(([id, render]) => toContribution(id, render)),
    ...(withRelations ? [toContribution("view.relations", RelationsView)] : []),
  ];
  const slots = loadSlots(contributions);
  const controller = new AbortController();
  const host = document.createElement("main");
  document.body.append(host);
  await SharedReact.act(async () => {
    const el = await slots.renderComponent(
      { componentId: "view.object-page", instanceId: "obj-1" },
      OPS,
      invokeTask,
      controller.signal,
      { route: ["collection", "task.list", "task-1"] },
    );
    host.append(el);
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
  return {
    host,
    cleanup: () => {
      controller.abort();
      host.remove();
    },
  };
}

void test("renderComponent wires hasReactComponent so object-page mounts view.relations when present and FallbackRelations when absent", async () => {
  const withRel = await renderObjectViaCompose(true);
  try {
    const link = withRel.host.querySelector('a[href="#object/work.task/task-2"]');
    assert.ok(link, "expected view.relations to resolve and render a link to task-2");
    assert.equal(link.textContent, "Target Task Title");
    assert.equal(withRel.host.textContent.includes("Component unavailable"), false);
  } finally {
    withRel.cleanup();
  }

  const withoutRel = await renderObjectViaCompose(false);
  try {
    assert.equal(
      withoutRel.host.querySelector('a[href="#object/work.task/task-2"]'),
      null,
      "expected FallbackRelations instead of view.relations link when view.relations is absent",
    );
    assert.ok(withoutRel.host.textContent.includes("task-2"), "expected FallbackRelations to render raw targetId");
    assert.equal(withoutRel.host.textContent.includes("Target Task Title"), false);
    assert.equal(withoutRel.host.textContent.includes("Component unavailable"), false);
  } finally {
    withoutRel.cleanup();
  }
});
