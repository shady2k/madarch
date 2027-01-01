import assert from "node:assert/strict";
import { createElement as h, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  UiComponentContext,
  UiReactComponentProps,
  UiStageItemProps,
} from "../packages/contracts/ui/src/index.ts";

import { fixtureProps, fixtureUiContext } from "../test-support/ui-fixture-component.ts";

export { h };
interface Call {
  readonly "aria-pressed"?: boolean | string;
  readonly actions?: ReactNode;
  readonly activeId?: string;
  readonly badge?: ReactNode;
  readonly children?: ReactNode;
  readonly content?: ReactNode;
  readonly collection?: { data?: { total?: number } };
  readonly data?: { total?: number };
  readonly description?: string;
  readonly disabled?: boolean;
  readonly fallback?: () => ReactNode;
  readonly filterPanel?: ReactNode;
  readonly form?: ReactNode;
  readonly href?: string;
  readonly open?: boolean;
  readonly trigger?: ReactNode;
  readonly item?: UiStageItemProps["item"];
  readonly items?: readonly { href?: string; label: ReactNode; value?: ReactNode }[];
  readonly kind?: string;
  readonly label?: ReactNode;
  readonly max?: number;
  readonly placeholder?: string;
  readonly rows?: readonly object[];
  readonly selected?: string;
  readonly title?: string;
  readonly type?: string;
  readonly value?: string | number;
  readonly variant?: string;
}
export type Stub = (props: Call) => ReactElement;

const s = (v: ReactNode | readonly object[]): string => {
  if (typeof v === "string") return v;
  if (v === undefined || v === null) return "";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
};
const kids = (p: Call) => p.children;
const rows = (p: Call) => p.items ?? [];

const STUBS: Record<string, Stub> = {
  "ui.page-header": (p) =>
    h(
      "header",
      { "data-title": s(p.title), "data-description": s(p.description), "data-variant": s(p.variant) },
      p.badge,
      p.actions,
      kids(p),
    ),
  "ui.badge": (p) => h("span", { "data-badge": s(p.variant) }, kids(p)),
  "ui.card": (p) =>
    h(
      "article",
      { "data-card": s(p.variant), "data-title": s(p.title), "data-description": s(p.description) },
      rows(p).map((i, n) => h("i", { key: n, "data-href": s(i.href) }, s(i.label))),
      p.content,
      kids(p),
    ),
  "ui.charts": (p) =>
    h(
      "div",
      { "data-chart": s(p.kind), "data-max": s(p.max), "data-rows": s(p.rows) },
      typeof p.fallback === "function" ? p.fallback() : null,
    ),
  "ui.definition-list": (p) =>
    h(
      "dl",
      { "data-dl": s(p.variant) },
      rows(p).map((i, n) => h("div", { key: n }, h("dt", null, s(i.label)), h("dd", null, i.value))),
    ),
  "ui.button": (p) =>
    p.href
      ? h("a", { href: s(p.href), "data-variant": s(p.variant) }, kids(p))
      : h(
          "button",
          {
            type: s(p.type),
            disabled: p.disabled === true,
            "data-variant": s(p.variant),
            "aria-pressed": s(p["aria-pressed"]),
          },
          kids(p),
        ),
  "ui.input": (p) => h("input", { type: s(p.type), placeholder: s(p.placeholder), value: s(p.value) }),
  "ui.disclosure": (p) => h("details", null, h("summary", null, s(p.label)), kids(p)),
  "ui.tabs": (p) =>
    h(
      "nav",
      { "data-tabs": s(p.activeId) },
      rows(p).map((i, n) => h("span", { key: n }, s(i.label))),
    ),
  "ui.collection-view": (p) => h("div", { "data-rows": s(p.data?.total), "data-filter": s(p.filterPanel) }),
  "ui.progress-summary": (p) => h("div", { "data-progress-summary": s(p.title) }),
  "ui.stage-item": (p) => h("div", { "data-passed": s(p.item?.active) }, s(p.item?.label)),
  "ui.stage-list": (p) =>
    h(
      "div",
      { "data-stage-list": s(p.label), "data-selected": s(p.selected) },
      rows(p).map((i, n) => h("span", { key: n }, s(i.label))),
    ),
  "ui.work-collection": (p) =>
    h("div", {
      "data-work-collection": s(p.title),
      "data-rows": s(p.collection?.data?.total),
    }),
};

export function renderUI<P>(
  Component: (p: UiReactComponentProps<P>) => ReactElement | null,
  props: P,
  extra: Record<string, Stub> = {},
) {
  const calls: Record<string, Call[]> = {};
  const stubs = { ...STUBS, ...extra };
  const components = Object.fromEntries(
    Object.entries(stubs).map(([id, stub]) => [
      id,
      fixtureProps<Call>((input) => {
        (calls[id] ??= []).push(input);
        return stub(input);
      }),
    ]),
  );
  const context = fixtureUiContext(
    components,
    {
      ...(props === undefined ? {} : { props: props as NonNullable<UiComponentContext["props"]> }),
      invoke: () => Promise.reject(new Error("unexpected invoke")),
    },
    (id) => {
      assert.fail(`missing stub ${id}`);
    },
  );
  const html = renderToStaticMarkup(h(Component, { context, props }));
  return { html, calls };
}
