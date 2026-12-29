import { expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiComponentContext, UiObjectBinding, UiObjectModel } from "../packages/contracts/ui/src/index.ts";
import { BodyRegion } from "../plugins/page/object/src/regions.tsx";
import { FragmentInspector } from "../plugins/page/object/src/fragment-inspector.tsx";
import { splitSentences } from "../plugins/renderer/markdown/src/fragments.ts";

test("splitSentences splits Russian and English sentences while preserving abbreviations and versions", () => {
  expect(splitSentences("Первое предложение. Второе предложение! Третье?")).toEqual([
    "Первое предложение. ",
    "Второе предложение! ",
    "Третье?",
  ]);
  expect(splitSentences("Use e.g. PostgreSQL 16.2. Keep т.д. intact.")).toEqual([
    "Use e.g. PostgreSQL 16.2. ",
    "Keep т.д. intact.",
  ]);
  expect(splitSentences("One sentence only.")).toEqual(["One sentence only."]);
});

const makeContext = (captured: { onActivate?: unknown; activeFragmentId?: unknown }): UiComponentContext =>
  ({
    instanceId: "test",
    componentId: "page.object",
    operations: [],
    invoke: () => Promise.resolve(null),
    signal: new AbortController().signal,
    rendererFormats: new Set(["markdown"]),
    hasReactComponent: (id: string) =>
      ["ui.reading-content", "ui.button", "ui.page-header", "ui.disclosure", "ui.badge", "ui.stack"].includes(id),
    component: (id: string) => (props: Record<string, unknown>): ReactElement => {
      if (id === "ui.reading-content") {
        captured.onActivate = props.onActivate;
        captured.activeFragmentId = props.activeFragmentId;
        return createElement("div", { "data-reading": String(props.format) }, String(props.source));
      }
      if (id === "ui.button") {
        return createElement("button", { type: "button", "data-btn": String(props.variant) }, props.children as ReactElement);
      }
      if (id === "ui.page-header") {
        return createElement("header", {}, String(props.title));
      }
      if (id === "ui.disclosure") {
        return createElement("section", { "data-disclosure": String(props.label) }, props.children as ReactElement);
      }
      if (id === "ui.badge") {
        return createElement("span", { "data-badge": String(props.variant) }, props.children as ReactElement);
      }
      return createElement("div", {}, props.children as ReactElement);
    },
  }) as unknown as UiComponentContext;

const adrModel: UiObjectModel = {
  ref: { entityKind: "doc.adr", id: "adr-0008" },
  owner: "adr",
  revision: 1,
  title: "ADR-0008",
  properties: {
    evidence: {
      source: "repo",
      path: "docs/adr/ADR-0008.md",
      lineStart: 1,
      lineEnd: 42,
      commitSha: "b3b8ac5",
    },
  },
  body: [{ kind: "value", id: "context", format: "markdown", value: "Первое. Второе." }],
  relations: [],
  schema: {
    entityType: "adr",
    kind: "doc.adr",
    titleField: "title",
    fieldRules: {},
    bodyFields: [{ field: "context", format: "markdown" }],
    acceptsBlocks: true,
    grounding: { blocks: [{ field: "context", kind: "field" }] },
  },
};

const binding = {
  owner: "adr",
  entityKind: "doc.adr",
  listOperation: "adr.list",
  schemaOperation: "adr.schema",
  detail: { operation: "adr.get", inputField: "id", idField: "id" },
  collection: { locales: { en: { fields: { context: "Context" } }, ru: { fields: { context: "Контекст" } } } },
  canUpdate: false,
} as unknown as UiObjectBinding;

test("BodyRegion wires sentence-level onActivate for markdown groundable fields instead of wrapping whole block", () => {
  const captured: { onActivate?: unknown; activeFragmentId?: unknown } = {};
  const html = renderToStaticMarkup(
    createElement(BodyRegion, {
      context: makeContext(captured),
      model: adrModel,
      binding,
      selectedFragment: { field: "context", fragmentId: "s-1", label: "Context", text: "Второе." },
      onFragment: () => {},
    }),
  );
  expect(html).toContain("data-groundable-field=\"context\"");
  expect(html).not.toContain("data-btn=\"ghost\"");
  expect(typeof captured.onActivate).toBe("function");
  expect(captured.activeFragmentId).toBe("s-1");
});

test("FragmentInspector shows file evidence fallback for deterministically imported records", () => {
  const html = renderToStaticMarkup(
    createElement(FragmentInspector, {
      context: makeContext({}),
      model: adrModel,
      address: { field: "context", fragmentId: "s-0", label: "Context", text: "Первое." },
      onBack: () => {},
    }),
  );
  expect(html).toContain("docs/adr/ADR-0008.md:1–42");
  expect(html).toContain("Первое.");
});
