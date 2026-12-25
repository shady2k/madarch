import assert from "node:assert/strict";
import { createElement as h, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiComponentContext, UiReactComponentProps } from "../packages/contracts/ui/src/index.ts";

export { h };
export type Call = Readonly<Record<string, unknown>>;
export type Stub = (props: Call) => ReactElement;

const s = (v: unknown): string => {
  if (typeof v === "string") return v;
  if (v === undefined || v === null) return "";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
};
const kids = (p: Call) => p.children as ReactNode;
const rows = (p: Call) => (p.items ?? []) as Record<string, unknown>[];

const STUBS: Record<string, Stub> = {
  "ui.page-header": (p) =>
    h(
      "header",
      { "data-title": s(p.title), "data-description": s(p.description), "data-variant": s(p.variant) },
      p.badge as ReactNode,
      p.actions as ReactNode,
      kids(p),
    ),
  "ui.badge": (p) => h("span", { "data-badge": s(p.variant) }, kids(p)),
  "ui.card": (p) =>
    h(
      "article",
      { "data-card": s(p.variant), "data-title": s(p.title), "data-description": s(p.description) },
      rows(p).map((i, n) => h("i", { key: n, "data-href": s(i.href) }, s(i.label))),
      kids(p),
    ),
  "ui.charts": (p) =>
    h(
      "div",
      { "data-chart": s(p.kind), "data-max": s(p.max), "data-rows": s(p.rows) },
      typeof p.fallback === "function" ? (p.fallback as () => ReactNode)() : null,
    ),
  "ui.definition-list": (p) =>
    h(
      "dl",
      { "data-dl": s(p.variant) },
      rows(p).map((i, n) => h("div", { key: n }, h("dt", null, s(i.label)), h("dd", null, i.value as ReactNode))),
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
  "ui.collection-view": (p) =>
    h("div", { "data-rows": s((p.data as { total?: number }).total), "data-filter": s(p.filterPanel) }),
  "ui.progress-summary": (p) => h("div", { "data-progress-summary": s(p.title) }),
  "ui.stage-item": (p) =>
    h("div", { "data-passed": s((p.item as { active?: boolean }).active) }, s((p.item as { label: string }).label)),
  "ui.stage-list": (p) =>
    h(
      "div",
      { "data-stage-list": s(p.label), "data-selected": s(p.selected) },
      rows(p).map((i, n) => h("span", { key: n }, s(i.label))),
    ),
  "ui.work-collection": (p) =>
    h("div", {
      "data-work-collection": s(p.title),
      "data-rows": s((p.collection as { data?: { total?: number } }).data?.total),
    }),
};

export function renderUI<P>(
  Component: (p: UiReactComponentProps<P>) => ReactElement | null,
  props: P,
  extra: Record<string, Stub> = {},
) {
  const calls: Record<string, Call[]> = {};
  const stubs = { ...STUBS, ...extra };
  const context = {
    operations: [],
    signal: new AbortController().signal,
    props,
    invoke: () => Promise.reject(new Error("unexpected invoke")),
    component: (id: string) => {
      const stub = stubs[id];
      assert.ok(stub, `missing stub ${id}`);
      return (p: Call) => {
        (calls[id] ??= []).push(p);
        return stub(p);
      };
    },
    hasReactComponent: (id: string) => id in stubs,
  } as unknown as UiComponentContext;
  const html = renderToStaticMarkup(h(Component, { context, props } as never));
  return { html, calls };
}
