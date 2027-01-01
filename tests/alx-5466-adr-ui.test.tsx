import { fixtureProps, fixtureUiContext } from "../test-support/ui-fixture-component.ts";
import { entityTestOperations } from "../test-support/entity-test-operations.ts";
import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  UiButtonProps,
  UiComponentContext,
  UiCopyKeyProps,
  UiDefinitionListProps,
  UiDisclosureProps,
  UiObjectBinding,
  UiObjectModel,
  UiPageHeaderProps,
  UiReadingContentProps,
} from "../packages/contracts/ui/src/index.ts";
import en from "../plugins/entity/adr/locales/en.json";
import ru from "../plugins/entity/adr/locales/ru.json";
import { buildProvider } from "../plugins/entity/adr/src/ops.ts";
import { ADR_TYPE_RULE } from "../plugins/entity/adr/src/spec.ts";
import type { EntityRuntime } from "../plugins/entity/adr/src/store.ts";
import { FormatValue } from "../plugins/page/object/src/format-value.tsx";
import { HeaderKeyControl } from "../plugins/page/object/src/key-copy.tsx";
import { PropertiesRegion } from "../plugins/page/object/src/regions.tsx";
import { ContentView } from "../plugins/ui/collection-view/src/views.tsx";

const runtime: EntityRuntime = {
  backend: {
    apply: () => Promise.reject(new Error("Unexpected ADR fixture write")),
    read: () => Promise.reject(new Error("Unexpected ADR fixture read")),
  },
  resolveScope: (context) => ({
    graphId: context.workspaceId,
    subject: context.principal.id,
    revision: context.revision,
  }),
  lifecycle: new AbortController().signal,
  assertActive: () => {},
  maxPages: 1,
  pageSize: 10,
  now: () => "2026-12-24T00:00:00.000Z",
};

const adrList = entityTestOperations("adr").list;

const stubComponents = {
  "ui.button": fixtureProps<UiButtonProps>((p) =>
    createElement("button", {
      type: "button",
      "aria-label": p["aria-label"],
      "data-testid": p["data-testid"],
      "data-copy": p.copyValue,
    }),
  ),
  "ui.copy-key": fixtureProps<UiCopyKeyProps>((p) => {
    const title = p.label ? `Copy ${p.label}` : "Copy key";
    const button = createElement("button", {
      type: "button",
      "aria-label": title,
      title,
      "data-testid": p.testId ?? `copy-key-${p.value}`,
      "data-copy": p.full ?? p.value,
    });
    return p.iconOnly ? button : createElement("span", { "data-copy-key": p.value }, p.value, button);
  }),
  "ui.page-header": fixtureProps<UiPageHeaderProps>((p) =>
    createElement("header", { "data-testid": "header", "data-variant": p.variant }, p.title),
  ),
  "ui.definition-list": fixtureProps<UiDefinitionListProps>((p) =>
    createElement(
      "dl",
      { "data-definition-list": "" },
      p.items.map((item) =>
        createElement("div", { key: item.id, "data-field": item.id }, item.label, ": ", item.value),
      ),
    ),
  ),
  "ui.disclosure": fixtureProps<UiDisclosureProps>((p) => createElement("details", { "data-disclosure": p.label })),
  "ui.reading-content": fixtureProps<UiReadingContentProps>((p) =>
    createElement("div", { "data-reading": String(p.format) }, String(p.source)),
  ),
  "ui.table": fixtureProps<{ keyColumn?: string; operation?: string; badgeColumns?: readonly string[] }>((p) =>
    createElement("div", {
      "data-table": "",
      "data-key-column": p.keyColumn,
      "data-operation": p.operation,
      "data-badge-columns": p.badgeColumns?.join(",") ?? "",
    }),
  ),
};

function stubContext(): UiComponentContext {
  return fixtureUiContext(stubComponents, {
    instanceId: "adr-ui",
    componentId: "page.object",
    invoke: () => Promise.reject(new Error("unmocked")),
  });
}

function bindingFor(
  owner: string,
  entityKind: string,
  label: string,
  locales: UiObjectBinding["collection"]["locales"] = {},
): UiObjectBinding {
  return {
    owner,
    entityKind,
    listOperation: `${owner}.list`,
    detail: { operation: `${owner}.get`, idField: "id", inputField: "id" },
    collection: { space: "Entities", label, locales, columns: [] },
    canUpdate: false,
  };
}

type CardFixture = Pick<UiObjectModel, "title" | "properties" | "ref" | "owner"> & {
  schema: Pick<UiObjectModel["schema"], "keyFields" | "titleField" | "fieldRules">;
};

function cardModel({ schema, ...fixture }: CardFixture): UiObjectModel {
  return {
    ...fixture,
    revision: 1,
    body: [],
    relations: [],
    schema: {
      ...schema,
      entityType: fixture.owner,
      kind: fixture.ref.entityKind,
      bodyFields: [],
      acceptsBlocks: false,
    },
  };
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
  const list = provider.operations.find((operation) => operation.name === adrList.name);
  expect(list?.collection?.columns).toEqual(["identifier", "title", "status", "date", "updatedAt"]);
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
          operation: adrList.name,
          badgeColumns: ["status"],
        },
        fields: [],
        views: [],
        state: { search: "", offset: 0, limit: 1, busy: false },
        allowed: [],
        onIntent: () => {},
      },
      settings: { display: "table" },
      columns: ["identifier", "title", "status", "date"],
      onSort: () => {},
    }),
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
  const model = cardModel({
    owner: "adr",
    ref: { entityKind: "doc.adr", id: "adr-1" },
    schema: {
      keyFields: ["identifier"],
      titleField: "title",
      fieldRules: { identifier: { type: "text" }, title: { type: "text" } },
    },
    properties: { identifier: "ADR-0008", title: "Авторизация CLI и MCP" },
    title: "Авторизация CLI и MCP",
  });
  const element = HeaderKeyControl({
    context: stubContext(),
    model,
    binding: bindingFor("adr", "doc.adr", "Архитектурные решения", {
      ru: { ...ru, "field-identifier": "Номер" },
      en: { "field-identifier": "Identifier" },
    }),
  });
  const html = renderToStaticMarkup(createElement("div", null, element));
  expect(html).toContain("ADR-0008");
  expect(html).toContain('data-copy="ADR-0008"');
  expect(html).toContain('data-testid="copy-key-ADR-0008"');
  expect(html).toContain("Copy Identifier");
});

test("card header shows visible short entity id when keyField equals titleField", () => {
  const shortModel = cardModel({
    owner: "role",
    ref: { entityKind: "core.role", id: "role-owner" },
    schema: {
      keyFields: ["name"],
      titleField: "name",
      fieldRules: { name: { type: "text" } },
    },
    properties: { name: "Владелец пространства" },
    title: "Владелец пространства",
  });
  const shortHtml = renderToStaticMarkup(
    createElement(
      "div",
      null,
      HeaderKeyControl({
        context: stubContext(),
        model: shortModel,
        binding: bindingFor("role", "core.role", "Роли"),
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
  const longModel = cardModel({
    owner: "file",
    ref: { entityKind: "code.file", id: longId },
    schema: {
      keyFields: ["path"],
      titleField: "path",
      fieldRules: { path: { type: "text" } },
    },
    properties: { path: "plugins/page/object/src/key-copy.tsx" },
    title: "plugins/page/object/src/key-copy.tsx",
  });
  const longHtml = renderToStaticMarkup(
    createElement(
      "div",
      null,
      HeaderKeyControl({
        context: stubContext(),
        model: longModel,
        binding: bindingFor("file", "code.file", "Файлы"),
      }),
    ),
  );
  expect(longHtml).toContain('data-copy-key="01941234-567…"');
  expect(longHtml).toContain(`data-copy="${longId}"`);
  expect(longHtml).toContain(`data-testid="copy-key-${longId}"`);
  expect(longHtml).toContain("Copy ID");
});

test("card header shows visible entity id when entity has no keyFields", () => {
  const model = cardModel({
    owner: "role",
    ref: { entityKind: "core.role", id: "role-admin" },
    schema: {
      titleField: "name",
      fieldRules: { name: { type: "text" } },
    },
    properties: {},
    title: "Администратор",
  });
  const html = renderToStaticMarkup(
    createElement(
      "div",
      null,
      HeaderKeyControl({
        context: stubContext(),
        model,
        binding: bindingFor("role", "core.role", "Роли"),
      }),
    ),
  );
  expect(html).toContain('data-copy-key="role-admin"');
  expect(html).toContain('data-copy="role-admin"');
  expect(html).toContain('data-testid="copy-key-role-admin"');
});

test("property list avoids duplicating a non-technical key copy control", () => {
  const model = cardModel({
    owner: "adr",
    ref: { entityKind: "doc.adr", id: "adr-1" },
    schema: {
      keyFields: ["identifier"],
      titleField: "title",
      fieldRules: { identifier: { type: "text" }, title: { type: "text" } },
    },
    properties: { identifier: "ADR-0008", title: "Авторизация CLI и MCP" },
    title: "Авторизация CLI и MCP",
  });
  const html = renderToStaticMarkup(
    createElement(PropertiesRegion, {
      context: stubContext(),
      model,
      binding: bindingFor("adr", "doc.adr", "Архитектурные решения", { ru, en }),
    }),
  );
  expect(html).toContain("ADR-0008");
  expect(html).not.toContain('data-testid="copy-key-ADR-0008"');
});
