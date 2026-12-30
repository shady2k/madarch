import { expect, test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { installLocalization, localization, type Dictionaries } from "../packages/contracts/i18n/src/index.ts";
import type {
  UiButtonProps,
  UiComponentContext,
  UiDisclosureProps,
  UiObjectModel,
  UiPageHeaderProps,
  UiRadioGroupProps,
} from "../packages/contracts/ui/src/index.ts";
import type { Edge, Node } from "../packages/entity-runtime/src/index.ts";
import { details, type Access } from "../plugins/entity/statement/src/sources.ts";
import { FragmentInspector } from "../plugins/page/object/src/fragment-inspector.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";

const str = (value: unknown): string => (typeof value === "string" ? value : "");

const components: Record<string, (props: Record<string, unknown>) => ReactElement | null> = {
  "ui.page-header": (props) => PageHeaderPlugin({ context: {} as never, props: props as unknown as UiPageHeaderProps }),
  "ui.disclosure": (props) => DisclosurePlugin({ context: {} as never, props: props as unknown as UiDisclosureProps }),
  "ui.button": (props) => ButtonPlugin({ context: makeContext() as never, props: props as unknown as UiButtonProps }),
  "ui.badge": (props) => createElement("span", { "data-badge": str(props.variant) }, props.children as ReactNode),
  "ui.alert": (props) => createElement("div", { "data-alert": str(props.variant) }, props.children as ReactNode),
  "ui.radio-group": (props) => {
    const options = (props.options as UiRadioGroupProps["options"] | undefined) ?? [];
    return createElement(
      "div",
      { role: "radiogroup", "data-value": str(props.value) },
      options.map((opt) => createElement("label", { key: opt.value, "data-radio-value": opt.value }, opt.label)),
    );
  },
};

const quoteOps = [
  {
    name: "quote.list",
    owner: "quote",
    mode: "read",
    entityKind: "doc.quote",
    entityType: "quote",
    collection: { detail: { operation: "quote.get", idField: "id", inputField: "id" }, idPrefix: "quote-" },
  },
  { name: "quote.get", owner: "quote", mode: "read", entityKind: "doc.quote", entityType: "quote" },
  { name: "quote.schema", owner: "quote", mode: "read", entityKind: "doc.quote", entityType: "quote" },
  {
    name: "statement.update",
    owner: "statement",
    mode: "write",
    entityKind: "doc.statement",
    entityType: "statement",
  },
];

function makeContext(overrides: Partial<UiComponentContext> = {}): UiComponentContext {
  return {
    instanceId: "test-object",
    componentId: "page.object",
    operations: quoteOps,
    signal: new AbortController().signal,
    hasReactComponent: (id: string) => Object.hasOwn(components, id),
    component: (id: string) => components[id] ?? (() => null),
    renderBlock: () => null,
    renderComponent: () => Promise.resolve(null),
    invoke: () => Promise.resolve({}),
    ...overrides,
  } as unknown as UiComponentContext;
}

const QUOTE_TEXT =
  "ИИ не должен выдумывать, поэтому каждое предложение должно опираться на факт.\nДолжна быть возможность увидеть факты по любому фрагменту.";
const QUOTE_DIGEST = "a".repeat(64);

function quoteModel(): UiObjectModel {
  return {
    ref: { entityKind: "doc.requirement", id: "req-1" },
    title: "Основания для ответа ИИ",
    properties: {},
    body: [],
    fragmentStatements: [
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
    ],
  } as unknown as UiObjectModel;
}

async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

function makeAccess(nodesById: ReadonlyMap<string, Node>): Access {
  const read = (_scope: unknown, query: { ids?: readonly string[]; includeJustifications?: boolean }) => {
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
  return {
    graph: { read } as never,
    scope: {} as never,
    signal: new AbortController().signal,
    context: {
      describeWorkspaceReads: (names: readonly string[]) => names.map((name) => ({ name })),
    } as never,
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
  const ground = resolved?.outgoing[0] as Record<string, unknown>;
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
  const unmatchedGround = unmatched?.outgoing[0] as Record<string, unknown>;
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
  } as unknown as UiObjectModel;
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
