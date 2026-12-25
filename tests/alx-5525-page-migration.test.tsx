import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiComponentContext, UiObjectModel } from "../packages/contracts/ui/src/index.ts";
import { CatalogTypePage } from "../plugins/page/catalog/src/type-page.tsx";
import { BaseLayoutView } from "../plugins/page/object/src/layout-renderer.tsx";
import { ListTitleRegion } from "../plugins/page/object/src/list-title.tsx";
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

test("page/catalog routes type pages through ui.type-definition with fallback", () => {
  const context = makeContext();
  const html = renderToStaticMarkup(createElement(CatalogTypePage, { context, entry: ENTRY }));
  expect(html).toContain('data-testid="catalog-type-page"');
  expect(html).toContain('data-type-definition="Task"');
  expect(html).toContain('data-about="Task type"');
  expect(html).toContain('data-diagram="graph TD; A--B"');
  expect(html).toContain('data-action-binding="#object/task/list"');
  expect(html).toContain('data-collection-view="fields"');
  const fallback = renderToStaticMarkup(
    createElement(CatalogTypePage, { context: makeContext(["ui.type-definition", "ui.record-header"]), entry: ENTRY }),
  );
  expect(fallback).toContain('data-testid="catalog-type-page"');
  expect(fallback).toContain('data-page-header="Task"');
  expect(fallback).toContain("Task type");
});

test("page/object base layout routes through ui.entity-page with fallback", () => {
  const context = makeContext();
  const html = renderToStaticMarkup(
    createElement(BaseLayoutView, { context, model: MODEL, binding: BINDING } as never),
  );
  expect(html).toContain('data-entity-page="1"');
  expect(html).toContain('data-record-header="Task One"');
  expect(html).toContain('data-has-properties="true"');
  expect(html).toContain('data-has-relations="true"');
  const fallback = renderToStaticMarkup(
    createElement(BaseLayoutView, {
      context: makeContext(["ui.entity-page"]),
      model: MODEL,
      binding: BINDING,
    } as never),
  );
  expect(fallback).toContain('data-layout-mode="base"');
  expect(fallback).toContain('data-region="title"');
  expect(fallback).not.toContain('data-entity-page="1"');
});

test("page/object list workspace routes through ui.entity-workspace with fallback", () => {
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
  const fallback = renderToStaticMarkup(
    createElement(ListTitleRegion, { ...props, context: makeContext(["ui.entity-workspace"]) } as never),
  );
  expect(fallback).toContain('data-tabs="Task One"');
  expect(fallback).toContain('data-body="1"');
});
