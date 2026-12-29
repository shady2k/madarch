import assert from "node:assert/strict";
import { test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseObjectPresentation } from "../packages/contracts/object/src/validate.ts";
import type { UiComponentContext, UiObjectModel } from "../packages/contracts/ui/src/index.ts";
import { schema as symbolSchema } from "../plugins/entity/symbol/src/schema.ts";
import { AroundRelations } from "../plugins/page/object/src/around.tsx";
import { EmbedItemView } from "../plugins/page/object/src/embed-view.tsx";
import { FormatValue } from "../plugins/page/object/src/format-value.tsx";
import CodeFrameComponent from "../plugins/ui/code-frame/src/browser.tsx";
import { EdgeListCard } from "../plugins/ui/relations/src/edge-card.tsx";
import SyntaxTokenComponent from "../plugins/ui/syntax-token/src/browser.tsx";

function hasStandaloneUnderline(className: string): boolean {
  return className.split(/\s+/).includes("underline");
}

function extractAnchorClasses(html: string): string[] {
  return [...html.matchAll(/<a\b[^>]*class="([^"]*)"/g)].map((m) => m[1] ?? "");
}

const codeFrameComponents = new Map<string, (props: Record<string, unknown>) => ReactNode>([
  [
    "ui.code-frame",
    (p) =>
      createElement("div", {
        className: "ui-code-frame",
        "data-title": typeof p.title === "string" ? p.title : "",
        "data-code": typeof p.code === "string" ? p.code : "",
        "data-copy": typeof p.copy === "string" ? p.copy : "",
        "data-line-numbers": p.lineNumbers === true ? "true" : "false",
      }),
  ],
  [
    "ui.button",
    (p) =>
      createElement(
        "button",
        {
          type: "button",
          "data-copy-value": typeof p.copyValue === "string" ? p.copyValue : "",
        },
        p.children as ReactNode,
      ),
  ],
  ["ui.badge", (p) => createElement("span", { "data-badge": "1" }, p.children as ReactNode)],
  ["ui.card", (p) => createElement("div", { "data-card": "1" }, p.content as ReactNode)],
  ["ui.page-header", (p) => createElement("h2", null, typeof p.title === "string" ? p.title : "")],
  ["ui.disclosure", (p) => createElement("div", null, p.children as ReactNode)],
]);

const fileOperations: UiComponentContext["operations"] = [
  {
    name: "file.list",
    owner: "file",
    description: "List files",
    entityKind: "code.file",
    collection: {
      space: "Entities",
      label: "Files",
      columns: ["path"],
      detail: { operation: "file.get", idField: "id", inputField: "id" },
    },
  },
  { name: "file.schema", owner: "file", description: "File schema", entityKind: "code.file" },
  { name: "file.get", owner: "file", description: "Get file", entityKind: "code.file" },
];

function makeContext(registry = codeFrameComponents): UiComponentContext {
  return {
    instanceId: "test-alx-5685",
    componentId: "page.object",
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    operations: fileOperations,
    invoke: () => Promise.resolve({}),
    hasReactComponent: (id) => registry.has(id),
    component: ((id: string) => registry.get(id) ?? (() => null)) as UiComponentContext["component"],
  };
}

test("symbol schema declares code as a bodyField with format code and languageField", () => {
  const parsed = parseObjectPresentation(symbolSchema.presentation);
  assert.ok(parsed);
  assert.deepEqual(parsed.bodyFields, [{ field: "code", format: "code", languageField: "language" }]);
});

test("parseObjectPresentation rejects empty languageField", () => {
  assert.equal(
    parseObjectPresentation({
      version: "1.0.0",
      acceptsBlocks: false,
      bodyFields: [{ field: "code", format: "code", languageField: "  " }],
    }),
    undefined,
  );
});

test("FormatValue renders format=code via real ui.code-frame with syntax highlighting, copy and lineNumbers", () => {
  const source = "export function hello() {\n  return 1;\n}";
  const registry = new Map<string, (props: Record<string, unknown>) => ReactNode>(codeFrameComponents);
  const ctx = makeContext(registry);
  registry.set("ui.syntax-token", (p) => createElement(SyntaxTokenComponent, { context: ctx, props: p }));
  registry.set("ui.code-frame", (p) => createElement(CodeFrameComponent, { context: ctx, props: p }));
  const html = renderToStaticMarkup(
    createElement(FormatValue, {
      context: ctx,
      format: "code",
      value: source,
      title: "Code",
      language: "typescript",
    }),
  );
  assert.match(html, /class="ui-code-frame\b/);
  assert.match(html, /data-language="typescript"/);
  assert.match(html, /ui-code-frame-title[^>]*>Code</);
  assert.match(html, /data-copy-value="export function hello\(\)/);
  assert.match(html, /ui-code-frame-number[^>]*>1</);
  assert.match(html, /ui-code-frame-number[^>]*>3</);
  assert.match(html, /data-kind="keyword"[^>]*>export</);
  assert.match(html, /data-kind="number"[^>]*>1</);
});

test("FormatValue delegates missing ui.code-frame to standard fallback without custom pre", () => {
  const missing: string[] = [];
  const html = renderToStaticMarkup(
    createElement(FormatValue, {
      context: makeContext(new Map()),
      format: "code",
      value: "const x = 1;",
      title: "Code",
      strict: true,
      onMissingComponent: (reason) => missing.push(reason),
    }),
  );
  assert.deepEqual(missing, ["missing:ui.code-frame"]);
  assert.doesNotMatch(html, /<pre\b/);
  assert.match(html, /<p\b/);
});

test("EdgeListCard links use hover:underline instead of permanent underline", () => {
  const links = new Map([["file-1", { href: "#file/file-1", title: "index.ts", owner: "file" }]]);
  const html = renderToStaticMarkup(
    createElement(EdgeListCard, {
      context: makeContext(),
      title: "Relations",
      groups: [
        {
          relationType: "code.symbol-file",
          edges: [{ id: "e-1", relationType: "code.symbol-file", targetId: "file-1" }],
        },
      ],
      totalEdges: 1,
      visibleLimits: {},
      onShowMore: () => undefined,
      links,
      loading: false,
      hideEmpty: false,
      canUnlink: false,
      unlinkLabel: "Unlink",
      direction: "forward",
      sources: new Map(),
    }),
  );
  const classes = extractAnchorClasses(html);
  assert.equal(classes.length, 1);
  const cls = classes[0] ?? "";
  assert.equal(hasStandaloneUnderline(cls), false);
  assert.match(cls, /\bhover:underline\b/);
});

test("AroundRelations links use hover:underline instead of permanent underline", () => {
  const model: UiObjectModel = {
    ref: { entityKind: "code.symbol", id: "sym-1" },
    owner: "symbol",
    revision: 1,
    schema: {
      entityType: "symbol",
      kind: "code.symbol",
      titleField: "name",
      fieldRules: {},
      bodyFields: [{ field: "code", format: "code" }],
      acceptsBlocks: true,
    },
    title: "hello",
    properties: {},
    body: [],
    relations: [
      {
        direction: "out",
        key: "code.symbol-file",
        target: { entityKind: "code.file", id: "file-1" },
        label: "index.ts",
      },
    ],
  };
  const html = renderToStaticMarkup(
    createElement(AroundRelations, {
      context: makeContext(),
      model,
      queryHrefs: new Map(),
    }),
  );
  const classes = extractAnchorClasses(html);
  assert.equal(classes.length, 1);
  const cls = classes[0] ?? "";
  assert.equal(hasStandaloneUnderline(cls), false);
  assert.match(cls, /\bhover:underline\b/);
});

test("EmbedItemView fallback link uses hover:underline instead of permanent underline", () => {
  const html = renderToStaticMarkup(
    createElement(EmbedItemView, {
      context: makeContext(),
      item: {
        kind: "embed",
        id: "emb-1",
        ref: { source: { entityKind: "code.file", id: "file-1" } },
      },
    }),
  );
  const classes = extractAnchorClasses(html);
  assert.equal(classes.length, 1);
  const cls = classes[0] ?? "";
  assert.equal(hasStandaloneUnderline(cls), false);
  assert.match(cls, /\bhover:underline\b/);
});
