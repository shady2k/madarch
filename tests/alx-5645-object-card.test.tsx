import assert from "node:assert/strict";
import { test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  UiComponentContext,
  UiDefinitionListProps,
  UiDiagramFrameProps,
  UiObjectBinding,
  UiObjectModel,
  UiPageHeaderProps,
} from "../packages/contracts/ui/src/index.ts";
import { fixtureProps, fixtureUiContext } from "../test-support/ui-fixture-component.ts";
import { erDiagram } from "../plugins/fill/db-schema/src/diagram.ts";
import { parseSchemaFile } from "../plugins/fill/db-schema/src/parse.ts";
import { FormatValue, safeText } from "../plugins/page/object/src/format-value.tsx";
import { PropertiesRegion } from "../plugins/page/object/src/regions.tsx";

const stubs = {
  "ui.page-header": fixtureProps<UiPageHeaderProps>((p) =>
    createElement(
      "header",
      { "data-variant": p.variant ?? "" },
      createElement("h2", null, p.title),
      p.actions ? createElement("div", { "data-actions": "1" }, p.actions) : null,
    ),
  ),
  "ui.stack": fixtureProps<{ children?: ReactNode }>((p) => createElement("div", { "data-stack": "1" }, p.children)),
  "ui.diagram-frame": fixtureProps<UiDiagramFrameProps>((p) =>
    createElement("div", {
      "data-diagram-frame": "1",
      "data-title": p.title,
      "data-hide-title": String(Boolean(p.hideTitle)),
      "data-format": p.format,
    }),
  ),
};

function makeContext(withDefList = true): UiComponentContext {
  return fixtureUiContext(
    {
      ...stubs,
      ...(withDefList
        ? {
            "ui.definition-list": fixtureProps<UiDefinitionListProps>((p) =>
              createElement(
                "dl",
                { "data-variant": p.variant ?? "" },
                p.items.map((item) =>
                  createElement("div", { key: item.id, "data-field": item.id }, item.label, ": ", item.value),
                ),
              ),
            ),
          }
        : {}),
    },
    { instanceId: "test-alx-5645", componentId: "page.object" },
    () => null,
  );
}

test("safeText formats nested objects and record arrays without unavailable fallback", () => {
  const columns = [
    { name: "id", type: "uuid", nullable: false },
    { name: "secret_hash", type: "text", nullable: false },
  ];
  const text = safeText(columns, (key) => ({ name: "Имя", type: "Тип", nullable: "NULL" })[key] ?? key);
  assert.doesNotMatch(text, /unavailable|недоступно/i);
  assert.match(text, /Имя: id/);
  assert.match(text, /Тип: uuid/);
  assert.match(text, /Имя: secret_hash/);
});

test("FormatValue renders record-list and nested objects via ui.definition-list with section title and action", () => {
  const html = renderToStaticMarkup(
    createElement(FormatValue, {
      context: makeContext(true),
      format: "record-list",
      title: "Колонки",
      titleAction: createElement("button", { type: "button" }, "i"),
      columnLabel: (key) => ({ name: "Имя", type: "Тип" })[key] ?? key,
      value: [{ name: "principal_id", type: "uuid", meta: { source: "fk" } }],
    }),
  );
  assert.match(html, /<h2>Колонки<\/h2>/);
  assert.match(html, /data-actions="1"/);
  assert.match(html, /principal_id/);
  assert.match(html, /uuid/);
  assert.match(html, /meta: fk|source: fk/);
  assert.doesNotMatch(html, /unavailable|недоступно/i);
});

test("FormatValue wraps mermaid diagram with section header and sets hideTitle on diagram frame", () => {
  const html = renderToStaticMarkup(
    createElement(FormatValue, {
      context: makeContext(true),
      format: "mermaid",
      title: "Диаграмма связей",
      titleAction: createElement("button", { type: "button" }, "i"),
      value: 'erDiagram\n  T1["t"] { uuid id PK }',
    }),
  );
  assert.match(html, /<h2>Диаграмма связей<\/h2>/);
  assert.match(html, /data-actions="1"/);
  assert.match(html, /data-hide-title="true"/);
});

const model: UiObjectModel = {
  ref: { entityKind: "code.table", id: "table-auth-browser-sessions" },
  owner: "table",
  revision: 1,
  schema: {
    entityType: "table",
    kind: "code.table",
    titleField: "name",
    fieldRules: { columns: { type: "record-list" } },
    bodyFields: [],
    acceptsBlocks: true,
  },
  title: "auth_browser_sessions",
  properties: {
    columns: [
      { name: "id", type: "uuid" },
      { name: "expires_at", type: "timestamptz" },
    ],
  },
  body: [],
  relations: [],
};
const detail = { operation: "table.get", inputField: "id", idField: "id" };
const binding: UiObjectBinding = {
  owner: "table",
  entityKind: model.ref.entityKind,
  listOperation: "table.list",
  detail,
  canUpdate: false,
  collection: {
    detail,
    space: "Data",
    columns: ["name"],
    label: "Таблицы",
    locales: {
      en: { "field-columns": "Columns", "field-name": "Name", "field-type": "Type" },
      ru: { "field-columns": "Колонки", "field-name": "Имя", "field-type": "Тип" },
    },
  },
};
test("PropertiesRegion renders record-list property via ui.definition-list instead of unavailable", () => {
  const html = renderToStaticMarkup(createElement(PropertiesRegion, { context: makeContext(true), model, binding }));
  assert.match(html, /data-variant="compact"/);
  assert.match(html, /expires_at/);
  assert.match(html, /timestamptz/);
  assert.doesNotMatch(html, /unavailable|недоступно/i);
});

test("erDiagram avoids unnecessary leading underscores on column types and names", () => {
  const tables = parseSchemaFile(
    "sessions.sql",
    `CREATE TABLE auth_browser_sessions (
      id uuid PRIMARY KEY,
      secret_hash text NOT NULL,
      principal_id uuid NOT NULL,
      expires_at timestamptz NOT NULL,
      pk text
    );`,
    true,
  );
  const diagram = erDiagram(tables, tables[0]);
  assert.match(diagram, /uuid id PK/);
  assert.match(diagram, /text secret_hash/);
  assert.match(diagram, /uuid principal_id/);
  assert.match(diagram, /timestamptz expires_at/);
  assert.match(diagram, /text _pk/);
  assert.doesNotMatch(diagram, /\b_uuid\b|\b_id\b|\b_secret_hash\b|\b_principal_id\b|\b_timestamptz\b|\b_expires_at\b/);
});
