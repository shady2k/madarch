import { expect, test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  UiComponentContext,
  UiObjectBinding,
  UiObjectModel,
  UiPageHeaderProps,
} from "../packages/contracts/ui/src/index.ts";
import { FormatValue } from "../plugins/page/object/src/format-value.tsx";
import { FragmentInspector } from "../plugins/page/object/src/fragment-inspector.tsx";
import { BodyRegion, TitleRegion } from "../plugins/page/object/src/regions.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";

const str = (value: unknown): string => (typeof value === "string" ? value : "");

const components: Record<string, (props: Record<string, unknown>) => ReactElement> = {
  "ui.page-header": (props) => PageHeaderPlugin({ context: {} as never, props: props as unknown as UiPageHeaderProps }),
  "ui.field-heading": (props) => createElement("div", { "data-field-heading": "1" }, str(props.label)),
  "ui.disclosure": (props) =>
    createElement(
      "details",
      { "data-disclosure": str(props.label) },
      createElement("summary", null, str(props.label)),
      props.children as ReactNode,
    ),
  "ui.button": (props) =>
    createElement(
      props.href ? "a" : "button",
      {
        className: "ui-button select-none",
        ...(props.href ? { href: str(props.href) } : { type: "button" }),
        "aria-label": str(props["aria-label"]) || undefined,
      },
      props.children as ReactNode,
    ),
  "ui.badge": (props) => createElement("span", { "data-badge": str(props.variant) }, props.children as ReactNode),
  "ui.metadata-line": (props) => createElement("div", { className: "ui-metadata-line" }, props.children as ReactNode),
  "ui.provenance-badge": (props) =>
    createElement(
      "span",
      { className: "ui-provenance-badge", "data-source": str(props.source), "data-commit": str(props.commit) },
      `${str(props.source)} ${str(props.commit)}`,
    ),
  "ui.copy-key": (props) => createElement("span", { "data-copy-key": str(props.value) }, str(props.value)),
  "ui.inline-content": (props) => createElement("p", null, str(props.source)),
  "ui.sequence-view": (props) => createElement("section", { "data-sequence-view": "1" }, props.children as ReactNode),
  "ui.stack": (props) => createElement("div", { "data-stack": "1" }, props.children as ReactNode),
  "ui.breadcrumb": () => createElement("nav", null, "Back"),
};

function makeContext(overrides: Partial<UiComponentContext> = {}): UiComponentContext {
  return {
    instanceId: "test-object",
    componentId: "page.object",
    operations: [],
    signal: new AbortController().signal,
    hasReactComponent: (id: string) => Object.hasOwn(components, id),
    component: (id: string) => components[id] ?? (() => null),
    renderBlock: () => null,
    renderComponent: () => Promise.resolve(null),
    invoke: () => Promise.resolve({}),
    ...overrides,
  } as unknown as UiComponentContext;
}

const binding = {
  owner: "use-case",
  collection: {
    label: "Сценарии использования",
    locales: {
      ru: {
        "field-goal": "Цель",
        "field-steps": "Основной сценарий",
        "field-identifier": "Код",
        "value-active": "Актуален",
      },
    },
  },
} as unknown as UiObjectBinding;

test("FormatValue step-list renders selectable row with number inside active highlight and no redundant sequence heading", () => {
  const steps = JSON.stringify([
    { id: "s1", order: 1, label: "Открыть карточку" },
    { id: "s2", order: 2, label: "Выделить текст шага" },
  ]);
  const html = renderToStaticMarkup(
    createElement(FormatValue, {
      context: makeContext(),
      format: "step-list",
      value: steps,
      title: "Основной сценарий",
      activeStep: "s2",
      onStep: () => {},
      sequenceParticipants: [{ id: "u", label: "Пользователь" }],
    }),
  );
  expect(html).toContain('data-slot="record-steps"');
  expect(html).not.toContain("select-none");
  expect(html).not.toContain("<button");
  expect(html).toContain('data-current="step"');
  expect(html).toContain('class="record-step-row" aria-current="step"');
  expect(html).toContain('class="record-step-number" aria-hidden="true">2.</span>');
  expect(html).not.toContain("Основной сценарий");
});

test("BodyRegion does not render inspect-fragment info buttons on field headers", () => {
  const model = {
    ref: { entityKind: "doc.use-case", id: "uc-1" },
    title: "Проверка",
    properties: {},
    body: [{ kind: "value", id: "goal", format: "markdown", value: "Проверить выделение" }],
  } as unknown as UiObjectModel;
  const html = renderToStaticMarkup(
    createElement(BodyRegion, { context: makeContext(), model, binding, onFragment: () => {} }),
  );
  expect(html).not.toContain("Разобрать фрагмент");
  expect(html).not.toContain("Inspect fragment");
  expect(html).toContain("Проверить выделение");
});

test("FragmentInspector renders calm section headings without disclosure spoilers", () => {
  const model = {
    ref: { entityKind: "doc.use-case", id: "uc-1" },
    title: "Проверка",
    properties: {},
    body: [],
    fragmentStatements: [
      {
        statement: { id: "st-1", fragmentField: "steps", fragmentStepId: "s2" },
        grounds: [{ evidence: { path: "docs/spec.md", lineStart: 10, commitSha: "abc1234567" } }],
        references: [{ ref: { entityKind: "doc.role", id: "r1" }, label: "Оператор", role: true }],
      },
    ],
  } as unknown as UiObjectModel;
  const html = renderToStaticMarkup(
    createElement(FragmentInspector, {
      context: makeContext(),
      model,
      address: { field: "steps", step: "s2", order: 2 },
      onBack: () => {},
    }),
  );
  expect(html).not.toContain("<details");
  expect(html).not.toContain("<summary");
  expect(html).toContain('data-field-heading="1"');
  expect(html).toContain("docs/spec.md:10");
  expect(html).toContain("Оператор");
});

test("TitleRegion uses statement provenance fallback and keeps leading key on one row on desktop", () => {
  const model = {
    ref: { entityKind: "doc.use-case", id: "uc-1" },
    title: "Длинный заголовок сценария использования",
    properties: { identifier: "UC-001", status: "active" },
    schema: {
      keyFields: ["identifier"],
      titleField: "title",
      fieldRules: { identifier: { type: "text" }, title: { type: "text" } },
    },
    body: [],
    fragmentStatements: [{ grounds: [{ evidence: { path: "src/app.ts", commitSha: "deadbeef1234" } }] }],
  } as unknown as UiObjectModel;
  const html = renderToStaticMarkup(createElement(TitleRegion, { context: makeContext(), model, binding }));
  expect(html).toContain("min-[640px]:flex-nowrap");
  expect(html).toContain("min-[640px]:flex-1");
  expect(html).toContain('data-source="src/app.ts"');
  expect(html).toContain('data-commit="deadbeef1234"');
});
