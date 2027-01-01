import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type {
  UiActionBindingProps,
  UiBadgeProps,
  UiBreadcrumbProps,
  UiButtonProps,
  UiCopyKeyProps,
  UiCriteriaListProps,
  UiFieldHeadingProps,
} from "../packages/contracts/ui/src/index.ts";
import ActionBindingPlugin from "../plugins/ui/action-binding/src/browser.tsx";
import CriteriaListPlugin from "../plugins/ui/criteria-list/src/browser.tsx";
import DefinitionListPlugin from "../plugins/ui/definition-list/src/browser.tsx";
import FieldHeadingPlugin from "../plugins/ui/field-heading/src/browser.tsx";
import RecordTrailPlugin from "../plugins/ui/record-trail/src/browser.tsx";
import { fixtureProps, fixtureUiContext } from "../test-support/ui-fixture-component.ts";

const completeOperation = {
  name: "task.complete",
  owner: "task",
  description: "Complete",
} satisfies OperationDescriptor;

function commandContext() {
  const buttons: UiButtonProps[] = [];
  const invoked: [string, GraphRow, AbortSignal][] = [];
  const context = fixtureUiContext(
    {
      "ui.button": fixtureProps<UiButtonProps>((props) => {
        buttons.push(props);
        return createElement(
          "button",
          {
            "data-testid": props["data-testid"],
            "data-variant": props.variant,
            disabled: props.disabled,
            type: props.type,
          },
          props.children,
        );
      }),
    },
    {
      operations: [completeOperation],
      invoke(operation, input, signal) {
        invoked.push([operation, graphRow.parse(input), signal]);
        return Promise.resolve({});
      },
    },
  );
  return { context, buttons, invoked };
}

test("ui.definition-list ruled variant renders shared rows and alignment", () => {
  const html = renderToStaticMarkup(
    createElement(DefinitionListPlugin, {
      context: fixtureUiContext({}),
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
  const copies: UiCopyKeyProps[] = [];
  const context = fixtureUiContext({
    "ui.badge": fixtureProps<UiBadgeProps>((props) => createElement("span", { "data-badge": "type" }, props.children)),
    "ui.copy-key": fixtureProps<UiCopyKeyProps>((props) => {
      copies.push(props);
      return createElement("span", {
        "data-copy-key": props.value,
        "data-testid": props.testId,
        "data-label": props.label,
      });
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
  expect(copies[0]).toMatchObject({
    value: "ADR-0008",
    full: "ADR-0008",
    label: "Identifier",
    testId: "copy-key-ADR-0008",
  });
});

test("ui.field-heading keeps explicit key metadata and omits copy without a value", () => {
  const context = fixtureUiContext({
    "ui.badge": fixtureProps<UiBadgeProps>((props) => createElement("span", null, props.children)),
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
  const breadcrumbs: UiBreadcrumbProps[] = [];
  const context = fixtureUiContext(
    {
      "ui.breadcrumb": fixtureProps<UiBreadcrumbProps>((props) => {
        breadcrumbs.push(props);
        return createElement(
          "nav",
          { "data-crumb": "" },
          ...props.items.map((item) => createElement("a", { key: item.label, href: item.href }, item.label)),
        );
      }),
    },
    {
      props: {
        items: ["ADR", { label: "Record", href: "#object/adr/1" }, { label: "  " }, { href: "#x" }],
        testId: "adr-trail",
      },
    },
  );
  const html = renderToStaticMarkup(createElement(RecordTrailPlugin, { context }));
  expect(html).toContain('data-testid="adr-trail"');
  expect(html).toContain("ADR");
  expect(html).toContain('href="#object/adr/1"');
  expect(breadcrumbs[0]?.items).toEqual([{ label: "ADR" }, { label: "Record", href: "#object/adr/1" }]);
  const empty = renderToStaticMarkup(createElement(RecordTrailPlugin, { context, props: { items: [] } }));
  expect(empty).toBe("");
});

test("ui.criteria-list renders ordered items, skips invalid entries and supports empty text", () => {
  const context = fixtureUiContext({});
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
  const { context, buttons, invoked } = commandContext();
  const props: UiActionBindingProps = {
    command: completeOperation.name,
    input: { id: "task-1" },
    label: "Complete task",
    testId: "complete-task",
    icon: "check",
    disabledReason: "Already done",
  };
  const html = renderToStaticMarkup(createElement(ActionBindingPlugin, { context, props }));
  buttons[0]?.onClick?.({});
  expect(invoked[0]?.[0]).toBe(completeOperation.name);
  expect(invoked[0]?.[1]).toEqual({ id: "task-1" });
  expect(html).toContain('data-testid="complete-task"');
  expect(html).toContain("Complete task");
  expect(html).toContain('data-variant="default"');
  expect(buttons[0]).toMatchObject({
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
  buttons[1]?.onClick?.({});
  expect(invoked).toHaveLength(1);
});

test("ui.action-binding renders a link with outline defaults and forwards link attributes", () => {
  const buttons: UiButtonProps[] = [];
  const context = fixtureUiContext({
    "ui.button": fixtureProps<UiButtonProps>((p) => {
      buttons.push(p);
      return createElement(
        "a",
        {
          "data-testid": p["data-testid"],
          href: p.href,
          target: p.target,
          rel: p.rel,
        },
        p.children,
      );
    }),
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
  expect(buttons[0]).toMatchObject({
    variant: "outline",
    size: "sm",
    href: "#object/task/1",
    className: "shrink-0",
  });
});
