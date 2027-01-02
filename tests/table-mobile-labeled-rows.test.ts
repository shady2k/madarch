import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { fixtureProps, fixtureUiContext } from "../test-support/ui-fixture-component.ts";
import { RowActions } from "../plugins/ui/table/src/table-views.tsx";
import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiButtonProps, UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import TableView from "../plugins/ui/table/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lookup = createComponentLookup(
  new Map([
    ["ui.badge", { render: BadgePlugin, framework: "react" }],
    ["ui.button", { render: ButtonPlugin, framework: "react" }],
  ]),
);

const ROWS = [
  {
    id: "evt-1",
    time: "10:50",
    event: "Created item",
    result: "rolled_back",
    author: "Local owner",
    causedBy: "—",
    via: "Web",
    duration: "81 ms",
  },
];

const LABELS = {
  time: "Time",
  event: "Event",
  result: "Result",
  author: "Actor",
  causedBy: "On behalf of",
  via: "Source",
  duration: "Duration",
};

const COLUMNS = ["time", "event", "result", "author", "causedBy", "via", "duration"];

const MOBILE_MEDIA = (() => ({
  matches: false,
  media: "(min-width: 700px)",
  onchange: null,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
  dispatchEvent: () => false,
})) as typeof window.matchMedia;

async function mountMobileTable(props: {
  mobileLabeledRows?: boolean;
  mobileHeaderColumns?: readonly string[];
  mobileFooterColumns?: readonly string[];
}): Promise<HTMLElement> {
  const prevMatchMedia = window.matchMedia;
  window.matchMedia = MOBILE_MEDIA;
  let el: HTMLElement | undefined;
  try {
    await SharedReact.act(() => {
      el = mountReactComponent(TableView, {
        instanceId: "tbl-mobile",
        componentId: "ui.table",
        operations: [],
        invoke: () => Promise.resolve({}),
        signal: new AbortController().signal,
        renderBlock: () => document.createElement("div"),
        renderComponent: () => Promise.resolve(document.createElement("div")),
        component: lookup,
        props: {
          rows: ROWS,
          columns: COLUMNS,
          columnLabels: LABELS,
          titleField: "event",
          badgeColumns: ["result"],
          mobileColumns: ["time", "result", "author", "causedBy", "via", "duration"],
          ...props,
        },
      } as UiComponentContext);
    });
  } finally {
    window.matchMedia = prevMatchMedia;
  }
  assert.ok(el);
  return el;
}

const fieldLabels = (el: HTMLElement) =>
  [...el.querySelectorAll('[data-testid="mobile-record-fields"] dt')].map((dt) => dt.textContent.trim());

const fieldValues = (el: HTMLElement) =>
  [...el.querySelectorAll('[data-testid="mobile-record-fields"] dd')].map((dd) => dd.textContent.trim());

void test("TableView omits labeled rows by default in MobileDefaultLayout", async () => {
  const el = await mountMobileTable({});
  assert.equal(el.querySelector('[data-testid="mobile-record-fields"]'), null);
  assert.ok(el.textContent.includes("Local owner"));
  assert.ok(!el.textContent.includes("On behalf of:"));
  assert.ok(!el.textContent.includes("—"));
});

void test("TableView renders labeled rows in MobileDefaultLayout without header/footer groups", async () => {
  const el = await mountMobileTable({ mobileLabeledRows: true });
  assert.deepEqual(fieldLabels(el), ["Time:", "Actor:", "On behalf of:", "Source:", "Duration:"]);
  assert.deepEqual(fieldValues(el), ["10:50", "Local owner", "—", "Web", "81 ms"]);
});

void test("TableView renders labeled rows in MobileBodyContent with header/footer groups", async () => {
  const el = await mountMobileTable({
    mobileLabeledRows: true,
    mobileHeaderColumns: ["time", "result"],
    mobileFooterColumns: ["duration"],
  });
  assert.deepEqual(fieldLabels(el), ["Actor:", "On behalf of:", "Source:"]);
  assert.deepEqual(fieldValues(el), ["Local owner", "—", "Web"]);
});

void test("table row actions fall back to null when activated without a click event", () => {
  const triggers: (HTMLElement | null)[] = [];
  const buttons: UiButtonProps[] = [];
  const context = fixtureUiContext({
    "ui.button": fixtureProps<UiButtonProps>((props) => createElement("button", null, props.children), buttons),
  });
  renderToStaticMarkup(
    createElement(RowActions, {
      context,
      actions: [
        {
          id: "open",
          label: "Open",
          onClick: (trigger) => {
            triggers.push(trigger);
          },
        },
      ],
    }),
  );
  buttons[0]?.onClick?.();
  assert.deepEqual(triggers, [null]);
});
