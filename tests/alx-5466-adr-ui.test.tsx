import { expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiComponentContext, UiObjectModel } from "../packages/contracts/ui/src/index.ts";
import ru from "../plugins/entity/adr/locales/ru.json";
import { buildProvider } from "../plugins/entity/adr/src/ops.ts";
import { ADR_TYPE_RULE } from "../plugins/entity/adr/src/spec.ts";
import type { EntityRuntime } from "../plugins/entity/adr/src/store.ts";
import { FormatValue } from "../plugins/page/object/src/format-value.tsx";
import { HeaderKeyControl } from "../plugins/page/object/src/key-copy.tsx";

const runtime = {
  backend: null,
  resolveScope: () => null,
  lifecycle: new AbortController().signal,
  assertActive: () => {},
  maxPages: 1,
  pageSize: 10,
  now: () => "2026-12-24T00:00:00.000Z",
} as unknown as EntityRuntime;

function stubContext(): UiComponentContext {
  const map: Record<string, (p: Record<string, unknown>) => ReactElement> = {
    "ui.button": (p) =>
      createElement("button", {
        type: "button",
        "aria-label": p["aria-label"],
        "data-testid": p["data-testid"],
        "data-copy": p.copyValue,
      }),
    "ui.page-header": (p) =>
      createElement("header", { "data-testid": "header", "data-variant": p.variant }, String(p.title)),
    "ui.reading-content": (p) => createElement("div", { "data-reading": String(p.format) }, String(p.source)),
  };
  return {
    instanceId: "adr-ui",
    componentId: "page.object",
    operations: [],
    signal: new AbortController().signal,
    hasReactComponent: (id: string) => Object.hasOwn(map, id),
    component: <P extends object>(id: string) => {
      const component = map[id];
      if (!component) throw new Error(`missing stub ${id}`);
      return component as unknown as (props: P) => ReactElement;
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
