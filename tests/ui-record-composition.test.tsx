import { expect, test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  UiComponentContext,
  UiRecordHeaderProps,
  UiRecordSummaryProps,
} from "../packages/contracts/ui/src/index.ts";
import RecordHeaderPlugin from "../plugins/ui/record-header/src/browser.tsx";
import RecordSummaryPlugin from "../plugins/ui/record-summary/src/browser.tsx";

type Stub = (props: Record<string, unknown>) => ReactElement;
const asStr = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);

function requiredStub(name: string): Stub {
  const stub = baseComponents[name];
  if (!stub) throw new Error(`missing stub ${name}`);
  return stub;
}

function contextFor(components: Record<string, Stub>) {
  const calls: Record<string, Record<string, unknown>[]> = {};
  const wrapped: Record<string, Stub> = {};
  for (const [id, stub] of Object.entries(components)) {
    calls[id] = [];
    wrapped[id] = (props) => {
      calls[id]?.push(props);
      return stub(props);
    };
  }
  const context = {
    instanceId: "record-composition-test",
    componentId: "test",
    operations: [],
    signal: new AbortController().signal,
    invoke: () => Promise.resolve({}),
    hasReactComponent: (id: string) => Object.hasOwn(wrapped, id),
    component: (id: string) => {
      const stub = wrapped[id];
      if (!stub) throw new Error(`unexpected component ${id}`);
      return stub;
    },
    renderBlock: () => null,
    renderComponent: () => Promise.resolve(null),
  } as unknown as UiComponentContext;
  return { context, calls };
}

function criteriaText(item: unknown): string {
  if (typeof item === "object" && item !== null && "label" in item) return asStr(item.label);
  return asStr(item);
}

const baseComponents: Record<string, Stub> = {
  "ui.page-header": (p) =>
    createElement(
      "header",
      { "data-header": "", "data-variant": asStr(p.variant), "data-title": asStr(p.title) },
      p.description ? createElement("p", null, asStr(p.description)) : null,
      p.breadcrumbs as ReactNode,
      p.actions as ReactNode,
    ),
  "ui.record-trail": (p) =>
    createElement(
      "nav",
      { "data-trail": "" },
      ...((p.items ?? []) as { label?: string; href?: string }[]).map((item) =>
        createElement("a", { key: item.label, href: item.href }, item.label),
      ),
    ),
  "ui.breadcrumb": (p) =>
    createElement(
      "nav",
      { "data-breadcrumb": "" },
      ...((p.items ?? []) as { label?: string }[]).map((item) =>
        createElement("span", { key: item.label }, item.label),
      ),
    ),
  "ui.criteria-list": (p) =>
    createElement(
      "ol",
      { "data-criteria-list": "" },
      ...((p.items ?? []) as unknown[]).map((item, index) => createElement("li", { key: index }, criteriaText(item))),
    ),
  "ui.disclosure": (p) =>
    createElement(
      "details",
      { "data-disclosure": asStr(p.label) },
      createElement("summary", null, asStr(p.label)),
      p.children as ReactNode,
    ),
  "ui.definition-list": (p) =>
    createElement(
      "dl",
      { "data-definition-list": asStr(p.variant, "default") },
      ...((p.items ?? []) as { id: string; label: ReactNode; value: ReactNode }[]).map((item) =>
        createElement("div", { key: item.id, "data-field": item.id }, item.label, ": ", item.value),
      ),
    ),
  "ui.field-heading": (p) =>
    createElement("span", { "data-field-heading": asStr(p.fieldKey), "data-type": asStr(p.type) }, asStr(p.label)),
};

test("ui.record-header composes page header, trail, criteria and actions", () => {
  const { context, calls } = contextFor(baseComponents);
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
  expect(calls["ui.criteria-list"]?.[0]?.items).toEqual(["Has owner", { label: "Accepted" }]);
});

test("ui.record-header falls back to breadcrumb and inline criteria without optional plugins", () => {
  const { context } = contextFor({
    "ui.page-header": requiredStub("ui.page-header"),
    "ui.breadcrumb": requiredStub("ui.breadcrumb"),
    "ui.disclosure": requiredStub("ui.disclosure"),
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
  const { context, calls } = contextFor(baseComponents);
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
  expect(calls["ui.definition-list"]?.[0]?.variant).toBe("default");
  expect(calls["ui.field-heading"]).toHaveLength(3);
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
