import { expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiComponentContext, UiObjectBinding, UiObjectModel } from "../packages/contracts/ui/src/index.ts";
import { BodyRegion } from "../plugins/page/object/src/regions.tsx";
import { FragmentInspector } from "../plugins/page/object/src/fragment-inspector.tsx";
import { attachInteractiveFragments, splitSentences } from "../plugins/renderer/markdown/src/fragments.ts";
import InlineContentComponent from "../plugins/ui/inline-content/src/browser.tsx";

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

const renderButton = (props: Record<string, unknown>): ReactElement =>
  typeof props.href === "string"
    ? createElement("a", { href: props.href, "data-btn": String(props.variant) }, props.children as ReactElement)
    : createElement("button", { type: "button", "data-btn": String(props.variant) }, props.children as ReactElement);

function renderMock(
  id: string,
  props: Record<string, unknown>,
  captured: { onActivate?: unknown; activeFragmentId?: unknown; component?: string },
): ReactElement {
  if (id === "ui.reading-content" || id === "ui.inline-content") {
    captured.component = id;
    captured.onActivate = props.onActivate;
    captured.activeFragmentId = props.activeFragmentId;
    const fmt = typeof props.format === "string" ? props.format : "inline";
    return createElement("div", { "data-renderer": id, "data-reading": fmt }, String(props.source));
  }
  if (id === "ui.button") return renderButton(props);
  if (id === "ui.page-header") return createElement("header", {}, String(props.title));
  if (id === "ui.disclosure") return createElement("section", { "data-disclosure": String(props.label) }, props.children as ReactElement);
  if (id === "ui.badge") return createElement("span", { "data-badge": String(props.variant) }, props.children as ReactElement);
  return createElement("div", {}, props.children as ReactElement);
}

const makeContext = (captured: {
  onActivate?: unknown;
  activeFragmentId?: unknown;
  component?: string;
}): UiComponentContext =>
  ({
    instanceId: "test",
    componentId: "page.object",
    operations: [],
    invoke: () => Promise.resolve(null),
    signal: new AbortController().signal,
    rendererFormats: new Set(["markdown"]),
    hasReactComponent: (id: string) =>
      [
        "ui.reading-content",
        "ui.inline-content",
        "ui.button",
        "ui.page-header",
        "ui.disclosure",
        "ui.badge",
        "ui.stack",
      ].includes(id),
    component: (id: string) => (props: Record<string, unknown>): ReactElement => renderMock(id, props, captured),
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
  collection: { locales: { en: { fields: { context: "Context", outcome: "Outcome" } }, ru: { fields: { context: "Контекст", outcome: "Результат" } } } },
  canUpdate: false,
} as unknown as UiObjectBinding;

test("BodyRegion wires sentence-level onActivate for markdown groundable fields instead of wrapping whole block", () => {
  const captured: { onActivate?: unknown; activeFragmentId?: unknown; component?: string } = {};
  const html = renderToStaticMarkup(
    createElement(BodyRegion, {
      context: makeContext(captured),
      model: adrModel,
      binding,
      selectedFragment: { field: "context", fragmentId: "s-1", label: "Context", text: "Второе." },
      onFragment: () => {},
    }),
  );
  expect(html).toContain('data-groundable-field="context"');
  expect(html).not.toContain('data-btn="ghost"');
  expect(captured.component).toBe("ui.reading-content");
  expect(typeof captured.onActivate).toBe("function");
  expect(captured.activeFragmentId).toBe("s-1");
});

test("BodyRegion wires sentence-level onActivate for plain fields (e.g. user-journey.outcome)", () => {
  const captured: { onActivate?: unknown; activeFragmentId?: unknown; component?: string } = {};
  const journeyModel: UiObjectModel = {
    ref: { entityKind: "doc.user-journey", id: "uj-001" },
    owner: "user-journey",
    revision: 1,
    title: "UJ-001",
    properties: {},
    body: [{ kind: "value", id: "outcome", format: "plain", value: "Первое предложение. Второе предложение." }],
    relations: [],
    schema: {
      entityType: "user-journey",
      kind: "doc.user-journey",
      titleField: "name",
      fieldRules: {},
      bodyFields: [{ field: "outcome", format: "plain" }],
      acceptsBlocks: false,
      grounding: { blocks: [{ field: "outcome", kind: "field", required: true }] },
    },
  };
  const html = renderToStaticMarkup(
    createElement(BodyRegion, {
      context: makeContext(captured),
      model: journeyModel,
      binding: { ...binding, owner: "user-journey", entityKind: "doc.user-journey" } as unknown as UiObjectBinding,
      selectedFragment: { field: "outcome", fragmentId: "s-1", label: "Outcome", text: "Второе предложение." },
      onFragment: () => {},
    }),
  );
  expect(html).toContain('data-groundable-field="outcome"');
  expect(html).not.toContain('data-btn="ghost"');
  expect(captured.component).toBe("ui.inline-content");
  expect(typeof captured.onActivate).toBe("function");
  expect(captured.activeFragmentId).toBe("s-1");
});

test("BodyRegion wires sentence-level onActivate for markdown fields with mentions via ui.inline-content", () => {
  const captured: { onActivate?: unknown; activeFragmentId?: unknown; component?: string } = {};
  const modelWithMention: UiObjectModel = {
    ...adrModel,
    body: [{ kind: "value", id: "context", format: "markdown", value: "Смотри API. Второе утверждение." }],
    fragmentStatements: [
      {
        statement: {
          id: "st-1",
          fragmentField: "context",
          fragmentId: "context",
        },
        references: [{ ref: { entityKind: "arch.api-operation", id: "api-1" }, label: "API", surface: "API" }],
        grounds: [],
      },
    ],
  };
  const html = renderToStaticMarkup(
    createElement(BodyRegion, {
      context: makeContext(captured),
      model: modelWithMention,
      binding,
      selectedFragment: { field: "context", fragmentId: "s-0", label: "Context", text: "Смотри API." },
      onFragment: () => {},
    }),
  );
  expect(html).toContain('data-groundable-field="context"');
  expect(html).not.toContain('data-btn="ghost"');
  expect(captured.component).toBe("ui.inline-content");
  expect(typeof captured.onActivate).toBe("function");
});

test("InlineContentComponent splits inline formatting boundaries and preserves mentions", () => {
  const ctx = makeContext({});
  const html = renderToStaticMarkup(
    createElement(InlineContentComponent, {
      context: ctx,
      props: {
        source: "Первое. **Второе API.**",
        mentions: [
          {
            id: "api-1",
            entityKind: "arch.api-operation",
            href: "#object/arch.api-operation/api-1",
            label: "API",
            surface: "API",
          },
        ],
        onActivate: () => {},
        activeFragmentId: "s-1",
      },
    } as never),
  );
  expect(html).toContain('data-fragment-id="s-0"');
  expect(html).toContain('data-fragment-id="s-1"');
  expect(html).toContain('data-current="fragment"');
  expect(html).toContain("<strong");
  expect(html).toContain('href="#object/arch.api-operation/api-1"');
});

test("attachInteractiveFragments splits around inline formatting and makes both nested list levels clickable", () => {
  GlobalRegistrator.register();
  try {
    const root = document.createElement("div");
    root.innerHTML = `<p>Первое. <strong>Второе.</strong></p><ul><li>Родитель<ul><li>Ребёнок</li></ul></li></ul>`;
    const hits: { id: string; text?: string | undefined }[] = [];
    attachInteractiveFragments(root, (hit) => {
      if (hit.type === "fragment") hits.push({ id: hit.id, text: hit.text });
    });

    const pFrags = [...root.querySelectorAll("p [data-fragment-id]")];
    expect(pFrags.length).toBe(2);
    expect(pFrags[0]?.textContent.trim()).toBe("Первое.");
    expect(pFrags[1]?.textContent.trim()).toBe("Второе.");
    expect(pFrags[1]?.querySelector("strong")?.textContent).toBe("Второе.");

    const parentFrag = root.querySelector("ul > li > [data-fragment-id]");
    const childFrag = root.querySelector("ul > li > ul > li > [data-fragment-id]") as HTMLElement;
    expect(parentFrag?.textContent.trim()).toBe("Родитель");
    expect(childFrag.textContent.trim()).toBe("Ребёнок");

    childFrag.click();
    expect(hits).toEqual([{ id: childFrag.getAttribute("data-fragment-id") ?? "", text: "Ребёнок" }]);
  } finally {
    void GlobalRegistrator.unregister();
  }
});

test("FragmentInspector shows clickable link when fallback file evidence matches a relation", () => {
  const modelWithFileRel: UiObjectModel = {
    ...adrModel,
    relations: [
      {
        direction: "out",
        key: "grounded-in",
        target: { entityKind: "code.file", id: "file-adr-0008" },
        label: "docs/adr/ADR-0008.md",
      },
    ],
  };
  const html = renderToStaticMarkup(
    createElement(FragmentInspector, {
      context: makeContext({}),
      model: modelWithFileRel,
      address: { field: "context", fragmentId: "s-0", label: "Context", text: "Первое." },
      onBack: () => {},
    }),
  );
  expect(html).toContain('href="#object/code.file/file-adr-0008"');
  expect(html).toContain("docs/adr/ADR-0008.md:1–42");
  expect(html).toContain("Первое.");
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
