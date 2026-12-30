import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiComponentContext, UiObjectModel } from "../packages/contracts/ui/src/index.ts";
import { CatalogTypePage } from "../plugins/page/catalog/src/type-page.tsx";
import { BaseLayoutView } from "../plugins/page/object/src/layout-renderer.tsx";
import { ListTitleRegion } from "../plugins/page/object/src/list-title.tsx";
import { BodyRegion } from "../plugins/page/object/src/regions.tsx";
import { makeContext } from "../test-support/alx-5525-ui-stubs.tsx";

const ENTRY = {
  pluginId: "task",
  enabled: true,
  listOp: "task.list",
  prefix: "task",
  label: "Task",
  areaId: "work",
  areaLabel: "Work",
  areaOrder: 1,
  openLabel: "Open",
  section: "work",
  about: "Task type",
  fields: [{ name: "title", label: "Title", kind: "text" }],
  relations: [],
  schemaDiagram: "graph TD; A--B",
  queryHref: "#object/task/list",
};

const MODEL = {
  ref: { entityKind: "task", id: "t-1" },
  owner: "task",
  revision: 1,
  schema: {
    entityType: "task",
    kind: "task",
    titleField: "title",
    fieldRules: { title: { type: "text" } },
    acceptsBlocks: false,
  },
  title: "Task One",
  properties: { title: "Task One" },
  body: [],
  relations: [],
} as unknown as UiObjectModel;

const BINDING = {
  owner: "task",
  entityKind: "task",
  listOperation: "task.list",
  schemaOperation: "task.schema",
  detail: { operation: "task.get", idField: "id", inputField: "id" },
  collection: { space: "Work", label: "Tasks", columns: ["title"] },
  canUpdate: false,
};

test("page/catalog requires ui.type-definition for type pages", () => {
  const context = makeContext();
  const html = renderToStaticMarkup(createElement(CatalogTypePage, { context, entry: ENTRY }));
  expect(html).toContain('data-testid="catalog-type-page"');
  expect(html).toContain('data-type-definition="Task"');
  expect(html).toContain('data-about="Task type"');
  expect(html).toContain('data-diagram="graph TD; A--B"');
  expect(html).toContain('data-action-binding="#object/task/list"');
  expect(html).toContain('data-collection-view="fields"');
  for (const missing of [
    "ui.type-definition",
    "ui.collection-view",
    "ui.badge",
    "ui.action-binding",
    "ui.collection-message",
  ]) {
    expect(() =>
      renderToStaticMarkup(createElement(CatalogTypePage, { context: makeContext([missing]), entry: ENTRY })),
    ).toThrow();
  }
});

test("page/object base layout requires ui.entity-page", () => {
  const context = makeContext();
  const html = renderToStaticMarkup(
    createElement(BaseLayoutView, { context, model: MODEL, binding: BINDING } as never),
  );
  expect(html).toContain('data-entity-page="1"');
  expect(html).toContain('data-record-header="Task One"');
  expect(html).toContain('data-has-properties="false"');
  expect(html).toContain('data-has-relations="true"');
  expect(() =>
    renderToStaticMarkup(
      createElement(BaseLayoutView, {
        context: makeContext(["ui.entity-page"]),
        model: MODEL,
        binding: BINDING,
      } as never),
    ),
  ).toThrow();
});

test("page/object list workspace requires ui.entity-workspace", () => {
  const context: UiComponentContext = makeContext();
  const props = {
    context,
    model: MODEL,
    binding: BINDING,
    total: 4,
    viewTitle: "Tasks view",
    renderBody: () => createElement("div", { "data-body": "1" }),
  };
  const html = renderToStaticMarkup(createElement(ListTitleRegion, props as never));
  expect(html).toContain('data-entity-workspace="Task One"');
  expect(html).toContain('data-active-tab="records"');
  expect(html).toContain('data-body="1"');
  expect(html).toContain('data-badge="1"');
  expect(() =>
    renderToStaticMarkup(
      createElement(ListTitleRegion, { ...props, context: makeContext(["ui.entity-workspace"]) } as never),
    ),
  ).toThrow();
});

test("page/object list body hoists description under EntityWorkspace title", () => {
  const context = makeContext();
  const listModel = {
    ...MODEL,
    title: "Active tasks",
    body: [
      { kind: "value", id: "description", format: "markdown", value: "Long collection description" },
      { kind: "embed", id: "self-embed", ref: { source: MODEL.ref } },
    ],
  } as unknown as UiObjectModel;
  const html = renderToStaticMarkup(
    createElement(BodyRegion, {
      context,
      model: listModel,
      binding: BINDING,
      listTitle: { context, model: listModel, binding: BINDING },
    } as never),
  );
  const titleIdx = html.indexOf('data-entity-workspace="Active tasks"');
  const descIdx = html.indexOf('data-body-item="description"');
  expect(titleIdx).toBeGreaterThanOrEqual(0);
  expect(descIdx).toBeGreaterThan(titleIdx);
});
