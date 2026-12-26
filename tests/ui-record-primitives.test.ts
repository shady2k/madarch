import { expect, test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type {
  UiActionBindingProps,
  UiComponentContext,
  UiCriteriaListProps,
  UiFieldHeadingProps,
  UiRecordTrailProps,
} from "../packages/contracts/ui/src/index.ts";
import ActionBindingPlugin from "../plugins/ui/action-binding/src/browser.tsx";
import CriteriaListPlugin from "../plugins/ui/criteria-list/src/browser.tsx";
import DefinitionListPlugin from "../plugins/ui/definition-list/src/browser.tsx";
import FieldHeadingPlugin from "../plugins/ui/field-heading/src/browser.tsx";
import RecordTrailPlugin from "../plugins/ui/record-trail/src/browser.tsx";

type Stub = (props: Record<string, unknown>) => ReactElement;

function contextFor(components: Record<string, Stub>, operations: OperationDescriptor[] = []) {
  const calls: Record<string, Record<string, unknown>[]> = {};
  const wrapped: Record<string, Stub> = {};
  for (const [id, stub] of Object.entries(components)) {
    calls[id] = [];
    wrapped[id] = (props) => {
      calls[id]?.push(props);
      return stub(props);
    };
  }
  const invoked: unknown[][] = [];
  const context = {
    instanceId: "record-primitives-test",
    componentId: "test",
    operations,
    signal: new AbortController().signal,
    invoke: (operation: string, input: unknown, signal: AbortSignal) => {
      invoked.push([operation, input, signal]);
      return Promise.resolve({});
    },
    hasReactComponent: (id: string) => Object.hasOwn(wrapped, id),
    component: (id: string) => {
      const stub = wrapped[id];
      if (!stub) throw new Error(`unexpected component ${id}`);
      return stub;
    },
    renderBlock: () => null,
    renderComponent: () => Promise.resolve(null),
  } as unknown as UiComponentContext;
  return { context, calls, invoked };
}

const completeOperations = [
  { name: "task.complete", owner: "task", description: "Complete" },
] as unknown as OperationDescriptor[];

const commandButtonStub: Stub = (p) =>
  createElement(
    "button",
    {
      "data-testid": p["data-testid"],
      "data-variant": p.variant,
      disabled: p.disabled,
      type: p.type,
    },
    p.children as ReactNode,
  );

function commandContext() {
  return contextFor({ "ui.button": commandButtonStub }, completeOperations);
}

function click(calls: Record<string, Record<string, unknown>[]>, index: number): void {
  const handler = calls["ui.button"]?.[index]?.onClick as ((event: unknown) => void) | undefined;
  handler?.({});
}

test("ui.definition-list ruled variant renders shared rows and alignment", () => {
  const html = renderToStaticMarkup(
    createElement(DefinitionListPlugin, {
      context: contextFor({}).context,
      props: {
        variant: "ruled",
        items: [
          { id: "channel", label: "Connection", value: "CLI", align: "center" },
          { id: "address", label: "Workspace address", value: "https://example.test" },
        ],
      },
    }),
  );
  expect(html).toContain('class="ui-definition-list ui-definition-list-ruled m-0"');
  expect(html).toContain('data-variant="ruled"');
  expect(html.match(/class="ui-definition-row"/g)?.length).toBe(2);
  expect(html).toContain('data-align="center"');
  expect(html).toContain('data-align="start"');
  expect(html).toContain("<dt>Connection</dt>");
  expect(html).toContain("<dd>CLI</dd>");
});

test("ui.field-heading shows the label, data type and key copy", () => {
  const { context, calls } = contextFor({
    "ui.badge": (p) => createElement("span", { "data-badge": "type" }, p.children as ReactNode),
    "ui.copy-key": (p) =>
      createElement("span", {
        "data-copy-key": p.copyValue ?? p.value,
        "data-testid": p.testId,
        "data-label": p.label,
      }),
  });
  const props: UiFieldHeadingProps = {
    label: "Identifier",
    fieldKey: "identifier",
    type: "text",
    copyValue: "ADR-0008",
  };
  const html = renderToStaticMarkup(createElement(FieldHeadingPlugin, { context, props }));
  expect(html).toContain('data-testid="field-heading-identifier"');
  expect(html).toContain("Identifier");
  expect(html).toContain("identifier");
  expect(html).toContain('data-badge="type">text</span>');
  expect(calls["ui.copy-key"]?.[0]).toMatchObject({
    value: "ADR-0008",
    full: "ADR-0008",
    label: "Identifier",
    testId: "copy-key-ADR-0008",
  });
});

test("ui.field-heading keeps explicit key metadata and omits copy without a value", () => {
  const { context } = contextFor({
    "ui.badge": (p) => createElement("span", null, p.children as ReactNode),
    "ui.copy-key": () => createElement("span", null),
  });
  const props: UiFieldHeadingProps = {
    label: "Status",
    name: "status",
    kind: "enum",
    copyLabel: "Copy status",
    testId: "heading-status",
  };
  const html = renderToStaticMarkup(createElement(FieldHeadingPlugin, { context, props }));
  expect(html).toContain('data-testid="heading-status"');
  expect(html).toContain("status");
  expect(html).toContain(">enum</span>");
  expect(html).not.toContain("data-copy-key");
});

test("ui.record-trail normalizes breadcrumb items and delegates to ui.breadcrumb", () => {
  const { context, calls } = contextFor({
    "ui.breadcrumb": (p) =>
      createElement(
        "nav",
        { "data-crumb": "" },
        ...((p.items ?? []) as { label: string; href?: string }[]).map((item) =>
          createElement("a", { key: item.label, href: item.href }, item.label),
        ),
      ),
  });
  const props = {
    items: ["ADR", { label: "Record", href: "#object/adr/1" }, { label: "  " }, { href: "#x" }],
    testId: "adr-trail",
  } as unknown as UiRecordTrailProps;
  const html = renderToStaticMarkup(createElement(RecordTrailPlugin, { context, props }));
  expect(html).toContain('data-testid="adr-trail"');
  expect(html).toContain("ADR");
  expect(html).toContain('href="#object/adr/1"');
  expect(calls["ui.breadcrumb"]?.[0]?.items).toEqual([{ label: "ADR" }, { label: "Record", href: "#object/adr/1" }]);
  const empty = renderToStaticMarkup(createElement(RecordTrailPlugin, { context, props: { items: [] } }));
  expect(empty).toBe("");
});

test("ui.criteria-list renders ordered items, skips invalid entries and supports empty text", () => {
  const context = contextFor({}).context;
  const props: UiCriteriaListProps = {
    criteria: ["First condition", { id: "c2", text: "Second condition" }, { content: "Third" }, ""],
    testId: "acceptance-list",
  };
  const html = renderToStaticMarkup(createElement(CriteriaListPlugin, { context, props }));
  expect(html).toContain('data-testid="acceptance-list"');
  expect(html).toContain("First condition");
  expect(html).toContain("Second condition");
  expect(html).toContain("Third");
  expect(html.match(/<li /g)?.length).toBe(3);
  expect(html).toContain('data-criteria-index="0"');
  expect(html).toContain('aria-hidden="true"');
  expect(html).toContain(">1</span>");
  const empty = renderToStaticMarkup(
    createElement(CriteriaListPlugin, { context, props: { items: [], empty: "No criteria" } }),
  );
  expect(empty).toContain('data-testid="criteria-empty"');
  expect(empty).toContain("No criteria");
  expect(renderToStaticMarkup(createElement(CriteriaListPlugin, { context, props: { items: [] } }))).toBe("");
});

test("ui.action-binding renders a button for an available command", () => {
  const { context, calls, invoked } = commandContext();
  const props: UiActionBindingProps = {
    command: "task.complete",
    input: { id: "task-1" },
    label: "Complete task",
    testId: "complete-task",
    icon: "check",
    disabledReason: "Already done",
  };
  const html = renderToStaticMarkup(createElement(ActionBindingPlugin, { context, props }));
  click(calls, 0);
  expect(invoked[0]?.[0]).toBe("task.complete");
  expect(invoked[0]?.[1]).toEqual({ id: "task-1" });
  expect(html).toContain('data-testid="complete-task"');
  expect(html).toContain("Complete task");
  expect(html).toContain('data-variant="default"');
  expect(calls["ui.button"]?.[0]).toMatchObject({
    variant: "default",
    size: "sm",
    icon: "check",
    disabledReason: "Already done",
    type: "button",
  });
  expect(
    renderToStaticMarkup(createElement(ActionBindingPlugin, { context, props: { ...props, command: "task.nope" } })),
  ).toBe("");
  expect(renderToStaticMarkup(createElement(ActionBindingPlugin, { context, props: { ...props, show: false } }))).toBe(
    "",
  );
  renderToStaticMarkup(createElement(ActionBindingPlugin, { context, props: { ...props, disabled: true } }));
  click(calls, 1);
  expect(invoked).toHaveLength(1);
});

test("ui.action-binding renders a link with outline defaults and forwards link attributes", () => {
  const { context, calls } = contextFor({
    "ui.button": (p) =>
      createElement(
        "a",
        {
          "data-testid": p["data-testid"],
          href: p.href,
          target: p.target,
          rel: p.rel,
        },
        p.children as ReactNode,
      ),
  });
  const props: UiActionBindingProps = {
    href: "#object/task/1",
    label: "Open record",
    target: "_blank",
    rel: "noreferrer",
    className: "shrink-0",
    testId: "open-record",
  };
  const html = renderToStaticMarkup(createElement(ActionBindingPlugin, { context, props }));
  expect(html).toContain('href="#object/task/1"');
  expect(html).toContain('target="_blank"');
  expect(html).toContain('rel="noreferrer"');
  expect(calls["ui.button"]?.[0]).toMatchObject({
    variant: "outline",
    size: "sm",
    href: "#object/task/1",
    className: "shrink-0",
  });
});
