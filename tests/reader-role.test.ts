import "./dom.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { ReactElement } from "react";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiComponentType, UiObjectBinding, UiObjectModel } from "../packages/contracts/ui/src/index.ts";
import {
  readerRole,
  resolveRole,
  roleExpands,
  roleSetFromState,
  roleSourceFromPages,
  type UiComponentContext,
} from "../packages/contracts/ui/src/index.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { readSidebarConfig } from "../plugins/nav/sidebar/src/areas.ts";
import { groupBySpace } from "../plugins/nav/sidebar/src/spaces.ts";
import { BaseLayoutView } from "../plugins/page/object/src/layout-renderer.tsx";
import { PRODUCT_MANAGEMENT_PRESET as PM } from "../plugins/preset/product-management/src/index.ts";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import ReaderRoleSwitcher from "../plugins/ui/reader-role-switcher/src/browser.tsx";
import EntityPagePlugin from "../plugins/ui/entity-page/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = (await import("../plugins/interface/web/src/platform-runtime.ts")).__modules[
  "react-dom/client"
] as {
  readonly createRoot: (el: Element) => { render(node: unknown): void; unmount(): void };
};
const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
const roles = roleSetFromState({ applied: true, preset: { views: PM.views } });
assert.ok(roles);
const roleOf = (id: string) => resolveRole(roles, id);
const text = (v: unknown) => (typeof v === "string" ? v : "");
const pageFor = (componentId: string, props: Record<string, unknown>) => ({
  pageId: "home",
  href: "#home",
  page: { id: "home", nodes: [{ componentId, instanceId: "home", props }] },
});
const pagesWithRoles = [pageFor("page.home", { catalog: PM.views.catalog, roleSource: PM.views.roleSource })];
const makeOp = (name: string, label: string): OperationDescriptor => ({
  name,
  owner: name.split(".")[0] ?? name,
  description: label,
  collection: { space: "Entities", label, columns: ["title"] },
});
const OPS = [makeOp("task.list", "Tasks"), makeOp("requirement.list", "Requirements"), makeOp("adr.list", "ADRs")];

function resetRole(): void {
  localStorage.removeItem("madarch.reader-role");
  readerRole.sync();
}

afterEach(resetRole);
void test("roles are validated data and role ordering keeps declared groups first", () => {
  assert.equal(roleSetFromState({ applied: true, preset: { views: {} } }), undefined);
  assert.equal(
    roleSetFromState({ applied: true, preset: { views: { presentation: PM.views.catalog.presentation, roles: [] } } }),
    undefined,
  );
  assert.deepEqual(
    roles.roles.map((role) => role.id),
    ["all", "analyst", "architect", "developer", "product", "tester", "designer", "operations", "security"],
  );
  assert.equal(roles.defaultRole, "all");
  assert.equal(roleExpands(undefined, "properties"), undefined);
  assert.equal(roleExpands(roles.roles[0], "properties"), undefined);
  assert.equal(roleExpands(roleOf("analyst"), "properties"), true);
  assert.equal(roleExpands(roleOf("analyst"), "body"), false);
  assert.equal(roleSourceFromPages([] as never), undefined);
  assert.equal(roleSourceFromPages([pageFor("page.home", { roleSource: {} })] as never), undefined);
  assert.deepEqual(roleSourceFromPages(pagesWithRoles as never), { operation: "template.state" });
  assert.equal(roleSetFromState({ applied: false, preset: { views: PM.views } }), undefined);
  assert.deepEqual(roleSetFromState({ applied: true, preset: { views: PM.views } }), roles);

  const config = readSidebarConfig(pagesWithRoles as never);
  const ids = (roleId: string) => groupBySpace(OPS, config, roleOf(roleId)).map((group) => group.id);
  assert.deepEqual(ids("all"), ["tasks", "requirements", "rnd"]);
  assert.deepEqual(ids("analyst"), ["requirements", "tasks", "rnd"]);
  assert.deepEqual(ids("architect"), ["requirements", "rnd", "tasks"]);
});

const MODEL: UiObjectModel = {
  ref: { entityKind: "task", id: "t-1" },
  owner: "task",
  revision: 1,
  schema: {
    entityType: "task",
    kind: "task",
    titleField: "name",
    fieldRules: { name: { type: "text" } },
    bodyFields: [],
    acceptsBlocks: false,
  },
  title: "Task One",
  properties: { name: "Task One" },
  body: [],
  relations: [],
};
const BINDING: UiObjectBinding = {
  owner: "task",
  entityKind: "task",
  listOperation: "task.list",
  schemaOperation: "task.schema",
  detail: { operation: "task.get", idField: "id", inputField: "id" },
  collection: {
    space: "Entities",
    label: "Tasks",
    columns: ["name"],
    detail: { operation: "task.get", idField: "id", inputField: "id" },
  },
  canUpdate: false,
};

function objectComponents(holder: {
  context?: UiComponentContext;
}): Record<string, (props: Record<string, unknown>) => ReactElement | null> {
  return {
    "ui.entity-page": (props: Record<string, unknown>) =>
      SharedReact.createElement(EntityPagePlugin as never, { context: holder.context, props }),
    "ui.disclosure": (props: Record<string, unknown>) =>
      SharedReact.createElement(DisclosurePlugin as never, { context: holder.context, props }),
    "ui.page-header": (props: Record<string, unknown>) => SharedReact.createElement("header", null, text(props.title)),
    "ui.breadcrumb": () => SharedReact.createElement("nav", null),
    "ui.button": () => null,
    "ui.definition-list": (props: Record<string, unknown>) =>
      SharedReact.createElement(
        "dl",
        null,
        ...((props.items as { id: string; label: string; value: string }[] | undefined) ?? []).map((item) =>
          SharedReact.createElement("div", { key: item.id }, `${item.label}:${item.value}`),
        ),
      ),
  };
}

function objectContext(): UiComponentContext {
  const holder: { context?: UiComponentContext } = {};
  const components = objectComponents(holder);
  const context = {
    instanceId: "obj-1",
    componentId: "page.object",
    operations: OPS,
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: <P extends object>(id: string) => (components[id] ?? (() => null)) as unknown as UiComponentType<P>,
    hasReactComponent: (id: string) => Object.hasOwn(components, id),
    pages: pagesWithRoles as never,
    roles,
    props: undefined,
  } as UiComponentContext;
  holder.context = context;
  return context;
}
const baseView = (context: UiComponentContext, roleId: string) =>
  SharedReact.createElement(BaseLayoutView, { context, model: MODEL, binding: BINDING, role: roleOf(roleId) });

void test("base object regions expand by reader role and reset for the all role", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const context = objectContext();
  const openLabels = () =>
    [...host.querySelectorAll("details")].map((el) => [
      el.querySelector("summary")?.textContent,
      el.hasAttribute("open"),
    ]);
  await SharedReact.act(() => {
    root.render(baseView(context, "analyst"));
  });
  assert.deepEqual(openLabels(), [
    ["Content", false],
    ["Properties", true],
    ["Relations", false],
  ]);
  await SharedReact.act(() => {
    root.render(baseView(context, "architect"));
  });
  assert.deepEqual(openLabels(), [
    ["Content", false],
    ["Properties", true],
    ["Relations", true],
  ]);
  await SharedReact.act(() => {
    root.render(baseView(context, "all"));
  });
  assert.deepEqual(openLabels(), []);
  await SharedReact.act(() => {
    root.unmount();
  });
  host.remove();
});
async function mountSwitcher(props?: Record<string, unknown>, withRoles = true): Promise<HTMLElement> {
  const slots = loadSlots([
    { ...react, url: "/ui/0.js", componentId: "ui.reader-role-switcher", render: ReaderRoleSwitcher },
    { ...react, url: "/ui/1.js", componentId: "ui.button", render: ButtonPlugin },
    { ...react, url: "/ui/2.js", componentId: "ui.card", render: CardPlugin },
  ]);
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = await slots.renderComponent(
      {
        componentId: "ui.reader-role-switcher",
        instanceId: "role-switcher",
        ...(props ? { props } : {}),
      },
      [],
      () => Promise.resolve({}),
      new AbortController().signal,
      withRoles ? { roles } : {},
    );
  });
  assert.ok(el);
  return el;
}

void test("reader role switcher first visit persists choice and skip falls back to all", async () => {
  resetRole();
  const first = await mountSwitcher({ variant: "first-visit" });
  assert.ok(first.querySelector('[data-testid="role-first-visit"]'));
  const analyst = first.querySelector<HTMLButtonElement>('[data-testid="role-choice-analyst"]');
  assert.ok(analyst);
  await SharedReact.act(() => {
    analyst.click();
  });
  assert.deepEqual(JSON.parse(localStorage.getItem("madarch.reader-role") ?? "{}"), {
    readerRole: "analyst",
    chosen: true,
  });
  assert.deepEqual(readerRole.read(), { role: "analyst", chosen: true });

  resetRole();
  const again = await mountSwitcher({ variant: "first-visit" });
  const skip = again.querySelector<HTMLButtonElement>('[data-testid="role-skip"]');
  assert.ok(skip);
  await SharedReact.act(() => {
    skip.click();
  });
  assert.deepEqual(readerRole.read(), { role: "all", chosen: true });
  assert.deepEqual(JSON.parse(localStorage.getItem("madarch.reader-role") ?? "{}"), {
    readerRole: "all",
    chosen: true,
  });

  resetRole();
  const absent = await mountSwitcher({ variant: "first-visit" }, false);
  assert.equal(absent.querySelector('[data-testid="role-first-visit"]'), null);
  assert.equal(absent.textContent, "");
});
