import { expect, test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  UiButtonProps,
  UiComponentContext,
  UiDisclosureProps,
  UiObjectBinding,
  UiObjectModel,
  UiPageHeaderProps,
} from "../packages/contracts/ui/src/index.ts";
import { FormatValue } from "../plugins/page/object/src/format-value.tsx";
import { FragmentInspector } from "../plugins/page/object/src/fragment-inspector.tsx";
import { BodyRegion, TitleRegion } from "../plugins/page/object/src/regions.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";

const str = (value: unknown): string => (typeof value === "string" ? value : "");

const components: Record<string, (props: Record<string, unknown>) => ReactElement | null> = {
  "ui.page-header": (props) => PageHeaderPlugin({ context: {} as never, props: props as unknown as UiPageHeaderProps }),
  "ui.disclosure": (props) => DisclosurePlugin({ context: {} as never, props: props as unknown as UiDisclosureProps }),
  "ui.button": (props) => ButtonPlugin({ context: makeContext() as never, props: props as unknown as UiButtonProps }),
  "ui.icon": (props) => createElement("span", { "data-icon": str(props.name) }),
  "ui.input": (props) => createElement("input", { readOnly: true, value: str(props.value) }),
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

test("FormatValue step-list renders ui.button selectable row with number inside active highlight and no redundant sequence heading", () => {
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
  expect(html).toContain("<button");
  expect(html).toContain("ui-button");
  expect(html).toContain("select-text");
  expect(html).not.toContain("select-none");
  expect(html).toContain('data-current="step"');
  expect(html).toContain('aria-current="step"');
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

test("FragmentInspector renders calm section headings via ui.disclosure with collapsible=false", () => {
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
  expect(html).toContain("ui-disclosure");
  expect(html).toContain("docs/spec.md:10");
  expect(html).toContain("Оператор");
});

test("TitleRegion keeps leading key on one row across mobile and desktop and does not mix fragment evidence into entity provenance", () => {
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
  expect(html).toContain("flex-nowrap");
  expect(html).toContain("min-w-0 flex-1");
  expect(html).not.toContain("max-[639px]:flex-col");
  expect(html).not.toContain("ui-provenance-badge");
  expect(html).not.toContain("deadbeef1234");
  expect(html).not.toContain("src/app.ts");
});
