import { expect, test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiComponentContext, UiObjectModel } from "../packages/contracts/ui/src/index.ts";
import en from "../plugins/entity/adr/locales/en.json";
import ru from "../plugins/entity/adr/locales/ru.json";
import { buildProvider } from "../plugins/entity/adr/src/ops.ts";
import { ADR_TYPE_RULE } from "../plugins/entity/adr/src/spec.ts";
import type { EntityRuntime } from "../plugins/entity/adr/src/store.ts";
import { FormatValue } from "../plugins/page/object/src/format-value.tsx";
import { HeaderKeyControl } from "../plugins/page/object/src/key-copy.tsx";
import { PropertiesRegion } from "../plugins/page/object/src/regions.tsx";
import { ContentView } from "../plugins/ui/collection-view/src/views.tsx";

const runtime = {
  backend: null,
  resolveScope: () => null,
  lifecycle: new AbortController().signal,
  assertActive: () => {},
  maxPages: 1,
  pageSize: 10,
  now: () => "2026-12-24T00:00:00.000Z",
} as unknown as EntityRuntime;

const stubComponents: Record<string, (p: Record<string, unknown>) => ReactElement> = {
  "ui.button": (p) =>
    createElement("button", {
      type: "button",
      "aria-label": p["aria-label"],
      "data-testid": p["data-testid"],
      "data-copy": p.copyValue,
    }),
  "ui.copy-key": (p) => {
    const label = typeof p.label === "string" ? p.label : "";
    const title = label ? `Copy ${label}` : "Copy key";
    const value = typeof p.value === "string" ? p.value : "";
    const button = createElement("button", {
      type: "button",
      "aria-label": title,
      title,
      "data-testid": typeof p.testId === "string" ? p.testId : `copy-key-${value}`,
      "data-copy": typeof p.full === "string" ? p.full : value,
    });
    return p.iconOnly ? button : createElement("span", { "data-copy-key": value }, value, button);
  },
  "ui.page-header": (p) =>
    createElement("header", { "data-testid": "header", "data-variant": p.variant }, String(p.title)),
  "ui.definition-list": (p) =>
    createElement(
      "dl",
      { "data-definition-list": "" },
      ((p.items ?? []) as Array<{ id: string; label: string; value: ReactNode }>).map((item) =>
        createElement("div", { key: item.id, "data-field": item.id }, item.label, ": ", item.value),
      ),
    ),
  "ui.disclosure": (p) => createElement("details", { "data-disclosure": String(p.label) }),
  "ui.reading-content": (p) => createElement("div", { "data-reading": String(p.format) }, String(p.source)),
  "ui.table": (p) =>
    createElement("div", {
      "data-table": "",
      "data-key-column": p.keyColumn,
      "data-operation": p.operation,
      "data-badge-columns": Array.isArray(p.badgeColumns) ? p.badgeColumns.join(",") : "",
    }),
};

function stubContext(): UiComponentContext {
  return {
    instanceId: "adr-ui",
    componentId: "page.object",
    operations: [],
    signal: new AbortController().signal,
    hasReactComponent: (id: string) => Object.hasOwn(stubComponents, id),
    component: (id: string) => {
      const component = stubComponents[id];
      if (!component) throw new Error(`missing stub ${id}`);
      return component;
    },
    renderBlock: () => createElement("div"),
    renderComponent: () => Promise.resolve(createElement("div")),
    invoke: () => Promise.reject(new Error("unmocked")),
  } as unknown as UiComponentContext;
}

test("ADR entity locale label, key and full-width markdown body fields", () => {
  expect(ru.label).toBe("Архитектурные решения");
  expect(ADR_TYPE_RULE.key).toEqual(["identifier"]);
  expect(ADR_TYPE_RULE.presentation.bodyFields.map((item) => [item.field, item.format])).toEqual([
    ["context", "markdown"],
    ["decision", "markdown"],
    ["consequences", "markdown"],
    ["body", "markdown"],
  ]);
});

test("ADR list collection exposes number, title, status and date columns", () => {
  const provider = buildProvider(runtime);
  const list = provider.operations.find((operation) => operation.name === "adr.list");
  expect(list?.collection?.columns).toEqual(["identifier", "title", "status", "date"]);
  expect(list?.collection?.keyField).toBe("identifier");
  expect(list?.collection?.badgeColumns).toEqual(["status"]);
  expect(ru["field-identifier"]).toBe("Идентификатор");
  expect([ru["value-accepted"], en["value-accepted"]]).toEqual(["Принято", "Accepted"]);
});

test("collection view forwards key field, operation and status badges to the shared table", () => {
  const html = renderToStaticMarkup(
    createElement(ContentView, {
      context: stubContext(),
      raw: {
        data: {
          format: "row-set",
          version: "1.0.0",
          rows: [{ identifier: "ADR-0008", title: "Авторизация CLI", status: "accepted" }],
          total: 1,
          offset: 0,
          limit: 1,
          source: { entityKind: "doc.adr", id: "x" },
          keyField: "identifier",
          operation: "adr.list",
          badgeColumns: ["status"],
        },
        fields: [],
        allowed: [],
        onIntent: () => {},
      },
      settings: { display: "table" },
      columns: ["identifier", "title", "status", "date"],
      onSort: () => {},
    } as never),
  );
  expect(html).toContain('data-key-column="identifier"');
  expect(html).toContain('data-operation="adr.list"');
  expect(html).toContain('data-badge-columns="status"');
});

test("markdown body field renders localized section title above reading content", () => {
  const html = renderToStaticMarkup(
    createElement(FormatValue, {
      context: stubContext(),
      format: "markdown",
      value: "Контекст решения",
      title: "Контекст",
    }),
  );
  expect(html).toContain('data-testid="header"');
  expect(html).toContain('data-variant="section"');
  expect(html).toContain(">Контекст</header>");
  expect(html).toContain('data-reading="markdown"');
});

test("card header exposes compact copy control for a non-title key field", () => {
  const model = {
    schema: {
      keyFields: ["identifier"],
      titleField: "title",
      fieldRules: { identifier: { type: "text" }, title: { type: "text" } },
    },
    properties: { identifier: "ADR-0008", title: "Авторизация CLI и MCP" },
    title: "Авторизация CLI и MCP",
  } as unknown as UiObjectModel;
  const element = HeaderKeyControl({
    context: stubContext(),
    model,
    binding: {
      owner: "adr",
      collection: {
        label: "Архитектурные решения",
        locales: {
          ru: { ...ru, "field-identifier": "Номер" },
          en: { "field-identifier": "Identifier" },
        },
      },
    } as never,
  });
  const html = renderToStaticMarkup(createElement("div", null, element));
  expect(html).toContain("ADR-0008");
  expect(html).toContain('data-copy="ADR-0008"');
  expect(html).toContain('data-testid="copy-key-ADR-0008"');
  expect(html).toContain("Copy Identifier");
});

test("card header shows visible short entity id when keyField equals titleField", () => {
  const shortModel = {
    ref: { entityKind: "core.role", id: "role-owner" },
    schema: {
      keyFields: ["name"],
      titleField: "name",
      fieldRules: { name: { type: "text" } },
    },
    properties: { name: "Владелец пространства" },
    title: "Владелец пространства",
  } as unknown as UiObjectModel;
  const shortHtml = renderToStaticMarkup(
    createElement(
      "div",
      null,
      HeaderKeyControl({
        context: stubContext(),
        model: shortModel,
        binding: { owner: "role", collection: { label: "Роли", locales: {} } } as never,
      }),
    ),
  );
  expect(shortHtml).toContain('data-copy-key="role-owner"');
  expect(shortHtml).toContain('data-copy="role-owner"');
  expect(shortHtml).toContain('data-testid="copy-key-role-owner"');
  expect(shortHtml).toContain("Copy ID");
});

test("card header truncates long entity id while copying the full value", () => {
  const longId = "01941234-5678-7abc-def0-123456789abc";
  const longModel = {
    ref: { entityKind: "code.file", id: longId },
    schema: {
      keyFields: ["path"],
      titleField: "path",
      fieldRules: { path: { type: "text" } },
    },
    properties: { path: "plugins/page/object/src/key-copy.tsx" },
    title: "plugins/page/object/src/key-copy.tsx",
  } as unknown as UiObjectModel;
  const longHtml = renderToStaticMarkup(
    createElement(
      "div",
      null,
      HeaderKeyControl({
        context: stubContext(),
        model: longModel,
        binding: { owner: "file", collection: { label: "Файлы", locales: {} } } as never,
      }),
    ),
  );
  expect(longHtml).toContain('data-copy-key="01941234-567…"');
  expect(longHtml).toContain(`data-copy="${longId}"`);
  expect(longHtml).toContain(`data-testid="copy-key-${longId}"`);
  expect(longHtml).toContain("Copy ID");
});

test("card header shows visible entity id when entity has no keyFields", () => {
  const model = {
    ref: { entityKind: "core.role", id: "role-admin" },
    schema: {
      titleField: "name",
      fieldRules: { name: { type: "text" } },
    },
    properties: {},
    title: "Администратор",
  } as unknown as UiObjectModel;
  const html = renderToStaticMarkup(
    createElement(
      "div",
      null,
      HeaderKeyControl({
        context: stubContext(),
        model,
        binding: { owner: "role", collection: { label: "Роли", locales: {} } } as never,
      }),
    ),
  );
  expect(html).toContain('data-copy-key="role-admin"');
  expect(html).toContain('data-copy="role-admin"');
  expect(html).toContain('data-testid="copy-key-role-admin"');
});

test("property list avoids duplicating a non-technical key copy control", () => {
  const model = {
    schema: {
      keyFields: ["identifier"],
      titleField: "title",
      fieldRules: { identifier: { type: "text" }, title: { type: "text" } },
      acceptsBlocks: false,
    },
    properties: { identifier: "ADR-0008", title: "Авторизация CLI и MCP" },
    title: "Авторизация CLI и MCP",
    body: [],
    relations: [],
  } as unknown as UiObjectModel;
  const html = renderToStaticMarkup(
    createElement(PropertiesRegion, {
      context: stubContext(),
      model,
      binding: {
        owner: "adr",
        collection: {
          label: "Архитектурные решения",
          locales: { ru: { ...ru }, en: { ...en } },
        },
      } as never,
    }),
  );
  expect(html).toContain("ADR-0008");
  expect(html).not.toContain('data-testid="copy-key-ADR-0008"');
});
