import { expect, test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  UiBreadcrumbProps,
  UiCriteriaListProps,
  UiDefinitionListProps,
  UiDisclosureProps,
  UiFieldHeadingProps,
  UiPageHeaderProps,
  UiRecordHeaderProps,
  UiRecordSummaryProps,
} from "../packages/contracts/ui/src/index.ts";
import RecordHeaderPlugin from "../plugins/ui/record-header/src/browser.tsx";
import RecordSummaryPlugin from "../plugins/ui/record-summary/src/browser.tsx";
import { fixtureProps, fixtureUiContext } from "../test-support/ui-fixture-component.ts";

type HeaderStubProps = Omit<UiPageHeaderProps, "breadcrumbs"> & { breadcrumbs?: ReactNode };

const pageHeader = fixtureProps<HeaderStubProps>((p) =>
  createElement(
    "header",
    { "data-header": "", "data-variant": p.variant ?? "", "data-title": p.title },
    p.description ? createElement("p", null, p.description) : null,
    p.breadcrumbs,
    p.actions,
  ),
);
const breadcrumb = fixtureProps<UiBreadcrumbProps>((p) =>
  createElement(
    "nav",
    { "data-breadcrumb": "" },
    ...p.items.map((item) => createElement("span", { key: item.label }, item.label)),
  ),
);
const disclosure = fixtureProps<UiDisclosureProps>((p) =>
  createElement("details", { "data-disclosure": p.label }, createElement("summary", null, p.label), p.children),
);

const recordTrail = fixtureProps<UiBreadcrumbProps>((p) =>
  createElement(
    "nav",
    { "data-trail": "" },
    ...p.items.map((item) => createElement("a", { key: item.label, href: item.href }, item.label)),
  ),
);

function renderDefinitionList(props: UiDefinitionListProps) {
  return createElement(
    "dl",
    { "data-definition-list": props.variant ?? "default" },
    ...props.items.map((item) =>
      createElement("div", { key: item.id, "data-field": item.id }, item.label, ": ", item.value),
    ),
  );
}

function contextFor() {
  const criteriaCalls: UiCriteriaListProps[] = [];
  const definitionCalls: UiDefinitionListProps[] = [];
  const fieldCalls: UiFieldHeadingProps[] = [];
  const context = fixtureUiContext(
    {
      "ui.page-header": pageHeader,
      "ui.record-trail": recordTrail,
      "ui.breadcrumb": breadcrumb,
      "ui.criteria-list": fixtureProps<UiCriteriaListProps>(
        (p) =>
          createElement(
            "ol",
            { "data-criteria-list": "" },
            ...(p.items ?? []).map((item, index) =>
              createElement("li", { key: index }, typeof item === "string" ? item : (item.label ?? "")),
            ),
          ),
        criteriaCalls,
      ),
      "ui.disclosure": disclosure,
      "ui.definition-list": fixtureProps(renderDefinitionList, definitionCalls),
      "ui.field-heading": fixtureProps<UiFieldHeadingProps>(
        (p) => createElement("span", { "data-field-heading": p.fieldKey ?? "", "data-type": p.type ?? "" }, p.label),
        fieldCalls,
      ),
    },
    { instanceId: "record-composition-test" },
  );
  return { context, criteriaCalls, definitionCalls, fieldCalls };
}

test("ui.record-header composes page header, trail, criteria and actions", () => {
  const { context, criteriaCalls } = contextFor();
  const props: UiRecordHeaderProps = {
    title: "ADR-0008",
    description: "Decision record for the UI Kit",
    trail: [{ label: "ADR", href: "#catalog/adr" }, { label: "ADR-0008" }],
    criteria: ["Has owner", { label: "Accepted" }],
    actions: createElement("button", { "data-action": "select" }, "Select"),
    testId: "adr-header",
  };
  const html = renderToStaticMarkup(createElement(RecordHeaderPlugin, { context, props }));
  expect(html).toContain('data-testid="adr-header"');
  expect(html).toContain('data-title="ADR-0008"');
  expect(html).toContain('data-variant="entity"');
  expect(html).toContain("Decision record for the UI Kit");
  expect(html).toContain('data-trail=""');
  expect(html).toContain('href="#catalog/adr"');
  expect(html).toContain('data-criteria-list=""');
  expect(html).toContain("Has owner");
  expect(html).toContain("Accepted");
  expect(html).toContain('data-disclosure="Criteria · 2"');
  expect(html).toContain(">Select</button>");
  expect(criteriaCalls[0]?.items).toEqual(["Has owner", { label: "Accepted" }]);
});

test("ui.record-header falls back to breadcrumb and inline criteria without optional plugins", () => {
  const context = fixtureUiContext({
    "ui.page-header": pageHeader,
    "ui.breadcrumb": breadcrumb,
    "ui.disclosure": disclosure,
  });
  const props: UiRecordHeaderProps = {
    title: "Milestone",
    breadcrumbs: createElement("span", null, "custom breadcrumbs"),
    criteria: "First line\nSecond line",
  };
  const html = renderToStaticMarkup(createElement(RecordHeaderPlugin, { context, props }));
  expect(html).toContain('data-testid="record-header"');
  expect(html).toContain("custom breadcrumbs");
  expect(html).toContain("First line");
  expect(html).toContain("Second line");
  expect(html).toContain('data-disclosure="Criteria · 2"');
});

test("ui.record-summary renders field headings, technical disclosure and children fallback", () => {
  const { context, definitionCalls, fieldCalls } = contextFor();
  const props: UiRecordSummaryProps = {
    items: [
      { id: "identifier", label: "Identifier", value: "ADR-0008", type: "text", fieldKey: "identifier" },
      { id: "title", label: "Title", value: "Accepted decision" },
    ],
    technicalItems: [{ id: "uid", label: "UID", value: "abc", mono: true, fieldKey: "uid" }],
    technicalLabel: "Technical properties",
    testId: "adr-summary",
  };
  const html = renderToStaticMarkup(createElement(RecordSummaryPlugin, { context, props }));
  expect(html).toContain('data-testid="adr-summary"');
  expect(html).toContain('data-title="Properties"');
  expect(html).toContain('data-field="identifier"');
  expect(html).toContain("ADR-0008");
  expect(html).toContain('data-field="uid"');
  expect(html).toContain("abc");
  expect(html).toContain('data-testid="record-summary-technical"');
  expect(html).toContain('data-disclosure="Technical properties"');
  expect(definitionCalls[0]?.variant).toBe("default");
  expect(fieldCalls).toHaveLength(3);
  const children = renderToStaticMarkup(
    createElement(RecordSummaryPlugin, { context, props: { children: createElement("section", null, "Body") } }),
  );
  expect(children).toContain("<section>Body</section>");
  const titled = renderToStaticMarkup(
    createElement(RecordSummaryPlugin, {
      context,
      props: { title: "Decision", children: createElement("section", null, "Body") },
    }),
  );
  expect(titled).toContain('data-title="Decision"');
  expect(titled).toContain("<section>Body</section>");
  const empty = renderToStaticMarkup(
    createElement(RecordSummaryPlugin, { context, props: { items: [], empty: "Nothing to show" } }),
  );
  expect(empty).toContain("Nothing to show");
});
