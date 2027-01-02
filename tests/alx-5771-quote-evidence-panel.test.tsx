import { expect, test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { installLocalization, localization, type Dictionaries } from "../packages/contracts/i18n/src/index.ts";
import type { UiComponentContext, UiObjectModel, UiRadioGroupProps } from "../packages/contracts/ui/src/index.ts";
import { isJsonValue } from "../packages/contracts/object/src/index.ts";
import { jsonObject } from "../packages/contracts/ui/src/index.ts";
import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { fixtureComponent } from "../test-support/ui-fixture-component.ts";
import type { Edge, Node } from "../packages/entity-runtime/src/index.ts";
import { details, type Access } from "../plugins/entity/statement/src/sources.ts";
import { FragmentInspector, RecordEvidence } from "../plugins/page/object/src/fragment-inspector.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";

const str = (value: ReactNode): string => (typeof value === "string" ? value : "");

type StubProps = {
  variant?: string;
  value?: string;
  children?: ReactNode;
  options?: UiRadioGroupProps["options"];
};
const components: Readonly<Record<string, (props: StubProps, context: UiComponentContext) => ReactElement | null>> = {
  "ui.page-header": fixtureComponent(PageHeaderPlugin),
  "ui.disclosure": fixtureComponent(DisclosurePlugin),
  "ui.button": fixtureComponent(ButtonPlugin),
  "ui.badge": (props) => createElement("span", { "data-badge": str(props.variant) }, props.children),
  "ui.alert": (props) => createElement("div", { "data-alert": str(props.variant) }, props.children),
  "ui.radio-group": (props) => {
    const options = props.options ?? [];
    return createElement(
      "div",
      { role: "radiogroup", "data-value": str(props.value) },
      options.map((opt) => createElement("label", { key: opt.value, "data-radio-value": opt.value }, opt.label)),
    );
  },
};

const quoteOps: UiComponentContext["operations"] = [
  {
    name: "quote.list",
    owner: "quote",
    description: "List quotes",
    entityKind: "doc.quote",
    entityType: "quote",
    collection: {
      space: "Evidence",
      label: "Quotes",
      columns: ["title"],
      detail: { operation: "quote.get", idField: "id", inputField: "id" },
      idPrefix: "quote-",
    },
  },
  { name: "quote.get", owner: "quote", description: "Read quote", entityKind: "doc.quote", entityType: "quote" },
  { name: "quote.schema", owner: "quote", description: "Read quote", entityKind: "doc.quote", entityType: "quote" },
  {
    name: "graph.write",
    owner: "statement",
    description: "Write graph",
    entityKind: "doc.statement",
    entityType: "statement",
  },
];

function makeContext(overrides: Partial<UiComponentContext> = {}): UiComponentContext {
  const context: UiComponentContext = {
    instanceId: "test-object",
    componentId: "page.object",
    operations: quoteOps,
    signal: new AbortController().signal,
    hasReactComponent: (id: string) => Object.hasOwn(components, id),
    component: (id) => (props: object) => components[id]?.(props as StubProps, context) ?? null,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    invoke: () => Promise.resolve({}),
    ...overrides,
  };
  return context;
}

const QUOTE_TEXT =
  "ИИ не должен выдумывать, поэтому каждое предложение должно опираться на факт.\nДолжна быть возможность увидеть факты по любому фрагменту.";
const QUOTE_DIGEST = "a".repeat(64);

const quoteFragments = [
  {
    statement: {
      id: "stmt-1",
      version: 1,
      fragmentField: "statement",
      fragmentId: "statement",
      fragmentDigest: QUOTE_DIGEST,
      support: "unverified",
      acceptance: "proposed",
      freshness: "fresh",
    },
    grounds: [
      {
        toId: "quote-1",
        resolvedKind: "quote",
        resolvedEvidence: {
          text: QUOTE_TEXT,
          author: "Александр",
          context: "Чат 31.12.2026",
          captureVia: "mcp",
          reportedBy: "madarch-product-agent",
        },
        approvalBinding: {
          sourceId: "quote-1",
          sourceLocator: "quote:quote-1",
          sourceDigest: QUOTE_DIGEST,
        },
      },
    ],
  },
];

function quoteModel(): UiObjectModel {
  return {
    ref: { entityKind: "doc.requirement", id: "req-1" },
    title: "Основания для ответа ИИ",
    owner: "requirement",
    revision: 1,
    relations: [],
    schema: {
      entityType: "requirement",
      kind: "doc.requirement",
      titleField: "title",
      fieldRules: {},
      bodyFields: [],
      acceptsBlocks: false,
    },
    properties: {},
    body: [],
    fragmentStatements: quoteFragments,
  };
}

async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

function makeAccess(nodesById: ReadonlyMap<string, Node>): Access {
  const read: Access["graph"]["read"] = (_scope, query) => {
    const items = (query.ids ?? [])
      .map((rawId) => nodesById.get(rawId.replace(/^node:/, "")))
      .filter((n): n is Node => n !== undefined)
      .map((node) =>
        query.includeJustifications
          ? { id: `node:${node.id}`, fact: { kind: "node", value: node } }
          : { kind: "node", value: node },
      );
    return Promise.resolve({ items });
  };
  const signal = new AbortController().signal;
  return {
    graph: { read, apply: () => Promise.reject(new Error("Unexpected graph write in quote fixture")) },
    scope: { graphId: "fixture", subject: "fixture", revision: "1" },
    signal,
    context: {
      describeWorkspaceReads: (names = []) => names.map((name) => ({ name, owner: "fixture", description: name })),
      principal: { id: "fixture" },
      workspaceId: "fixture",
      revision: "1",
      opaque: undefined,
      signal,
    },
    now: () => "2026-12-31T00:00:00.000Z",
  };
}

const sampleStmt: Node = {
  id: "stmt-1",
  entityType: "statement",
  title: "Интерпретация",
  text: "Для любого фрагмента можно посмотреть основания.",
  version: 1,
  acceptance: "proposed",
  freshness: "fresh",
};

const sampleQuote: Node = {
  id: "quote-1",
  entityType: "quote",
  text: QUOTE_TEXT,
  author: "Александр",
  context: "Чат 31.12.2026",
  captureVia: "mcp",
  reportedBy: "madarch-product-agent",
  version: 1,
};

const quoteEdge: Edge = {
  id: "edge-1",
  fromId: "stmt-1",
  toId: "quote-1",
  relationType: "grounded-in",
  active: true,
  evidence: "quote",
};

test("statement details resolves quote grounded-in edge with exact text, author, and agent attribution", async () => {
  const wrongMarkerEdge: Edge = { ...quoteEdge, id: "edge-2", evidence: { sourceKind: "quote" } };
  const access = makeAccess(
    new Map([
      ["stmt-1", sampleStmt],
      ["quote-1", sampleQuote],
    ]),
  );
  const [resolved, unmatched] = await details(access, [
    { node: sampleStmt, edges: [quoteEdge] },
    { node: sampleStmt, edges: [wrongMarkerEdge] },
  ]);
  const ground = graphRow.parse(resolved?.outgoing[0]);
  expect(ground.resolvedKind).toBe("quote");
  expect(ground.resolvedEvidence).toEqual({
    text: QUOTE_TEXT,
    author: "Александр",
    context: "Чат 31.12.2026",
    captureVia: "mcp",
    reportedBy: "madarch-product-agent",
  });
  expect(ground.approvalBinding).toEqual({
    sourceId: "quote-1",
    sourceLocator: "quote:quote-1",
    sourceDigest: await sha256(QUOTE_TEXT),
  });
  const unmatchedGround = graphRow.parse(unmatched?.outgoing[0]);
  expect(unmatchedGround.resolvedKind).toBeUndefined();
});

function formatTemplate(tpl: string, params?: Readonly<Record<string, string | number>>): string {
  if (!params) return tpl;
  return Object.entries(params).reduce((acc, [key, value]) => acc.replaceAll(`{{${key}}}`, String(value)), tpl);
}

function withLocale(lang: "ru" | "en", run: () => void): void {
  const prev = localization();
  installLocalization({
    language: () => lang,
    languages: () => ["ru", "en"],
    select: () => {},
    subscribe: () => () => {},
    translate: (_ns: string, dicts: Dictionaries, key: string, params?: Readonly<Record<string, string | number>>) => {
      const tpl = dicts[lang]?.[key] ?? dicts.en?.[key] ?? key;
      return formatTemplate(tpl, params);
    },
  });
  try {
    run();
  } finally {
    installLocalization(prev);
  }
}

test("FragmentInspector renders quote source in RU with link and without confirm button", () => {
  withLocale("ru", () => {
    const html = renderToStaticMarkup(
      createElement(FragmentInspector, {
        context: makeContext(),
        model: quoteModel(),
        address: { field: "statement", fragmentId: "statement", label: "Основание" },
        onBack: () => {},
      }),
    );
    expect(html).toContain('data-verification-status="quote-basis"');
    expect(html).toContain("Есть основание (цитата) · не проверено");
    expect(html).not.toContain("Подтверждено источником");
    expect(html).toContain('data-source-kind="quote"');
    expect(html).toContain("Цитата · Дословно");
    expect(html).toContain("<blockquote");
    expect(html).toContain("ИИ не должен выдумывать");
    expect(html).toContain("Александр");
    expect(html).toContain("Передал агент madarch-product-agent");
    expect(html).toContain("Открыть цитату");
    expect(html).toContain("#object/doc.quote/quote-1");
    expect(html).not.toContain("Подтвердить");
    expect(html).not.toContain("Принять");
  });
});

test("FragmentInspector renders quote source in EN with localized labels and no confirm button", () => {
  withLocale("en", () => {
    const html = renderToStaticMarkup(
      createElement(FragmentInspector, {
        context: makeContext(),
        model: quoteModel(),
        address: { field: "statement", fragmentId: "statement", label: "Basis" },
        onBack: () => {},
      }),
    );
    expect(html).toContain('data-verification-status="quote-basis"');
    expect(html).toContain("Quote basis · unverified");
    expect(html).not.toContain("Source-grounded");
    expect(html).toContain("Quote · Verbatim");
    expect(html).toContain("Reported by agent madarch-product-agent");
    expect(html).toContain("Open quote");
    expect(html).toContain("#object/doc.quote/quote-1");
    expect(html).not.toContain("Confirm");
  });
});

const MIXED_DIGEST = "b".repeat(64);
const mixedGrounds = [
  {
    toId: "quote-1",
    resolvedKind: "quote",
    resolvedEvidence: { text: QUOTE_TEXT, author: "Александр", reportedBy: "madarch-product-agent" },
    approvalBinding: { sourceId: "quote-1", sourceLocator: "quote:quote-1", sourceDigest: QUOTE_DIGEST },
  },
  {
    toId: "doc-1",
    resolvedKind: "file",
    resolvedEvidence: { path: "docs/spec.md", lineStart: 10, lineEnd: 12, commitSha: "abc1234" },
    approvalBinding: {
      sourceId: "doc-1",
      sourceLocator: "file:repo|docs/spec.md|abc1234|10-12",
      sourceDigest: MIXED_DIGEST,
    },
  },
  {
    toId: "ext-1",
    resolvedKind: "external",
    resolvedEvidence: { url: "https://example.com/spec", quote: "excerpt" },
    approvalBinding: {
      sourceId: "ext-1",
      sourceLocator: "external:https://example.com/spec",
      sourceDigest: MIXED_DIGEST,
    },
  },
];

test("the record renders authorized quote and file sources using the same source projection", async () => {
  const access = makeAccess(
    new Map([
      ["stmt-1", sampleStmt],
      ["quote-1", sampleQuote],
    ]),
  );
  const [restricted] = await details({ ...access, context: { ...access.context, describeWorkspaceReads: () => [] } }, [
    { node: sampleStmt, edges: [quoteEdge] },
  ]);
  withLocale("ru", () => {
    const render = (grounds: unknown) => {
      const raw = { statement: sampleStmt, grounds };
      const row = isJsonValue(raw) ? jsonObject(raw) : undefined;
      if (!row) throw new Error("Invalid source fixture");
      return renderToStaticMarkup(createElement(RecordEvidence, { context: makeContext(), row }));
    };
    const visible = render(mixedGrounds);
    expect(visible).toContain("Со слов: Александр");
    expect(visible).toContain("<blockquote");
    expect(visible).toContain("docs/spec.md:10–12");
    expect(visible).not.toContain("Подтверждено источником");
    expect(render(restricted?.outgoing)).toBe("");
  });
});

function mixedModel(): UiObjectModel {
  return {
    ...quoteModel(),
    fragmentStatements: [
      {
        statement: {
          id: "stmt-mix",
          version: 2,
          fragmentField: "statement",
          fragmentId: "statement",
          fragmentDigest: MIXED_DIGEST,
          acceptance: "proposed",
          freshness: "fresh",
        },
        grounds: mixedGrounds,
      },
    ],
  };
}

test("FragmentInspector places one approval control below the list for quote + two approvable sources", () => {
  withLocale("ru", () => {
    const html = renderToStaticMarkup(
      createElement(FragmentInspector, {
        context: makeContext(),
        model: mixedModel(),
        address: { field: "statement", fragmentId: "statement", label: "Основание" },
        onBack: () => {},
      }),
    );
    const listEnd = html.indexOf("</ul>");
    const actionsStart = html.indexOf('data-region="fragment-actions"');
    expect(listEnd).toBeGreaterThan(-1);
    expect(actionsStart).toBeGreaterThan(listEnd);
    const listHtml = html.slice(0, listEnd);
    const actionsHtml = html.slice(actionsStart);
    expect(listHtml).not.toContain("Подтвердить");
    expect(actionsHtml.match(/Подтвердить/g)?.length).toBe(1);
    expect(actionsHtml).toContain('role="radiogroup"');
    expect(actionsHtml).toContain("docs/spec.md:10–12");
    expect(actionsHtml).toContain("https://example.com/spec");
    expect(actionsHtml).not.toContain("quote-1");
  });
});
