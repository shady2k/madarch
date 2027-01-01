import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { installLocalization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { eventsTraceOperation } from "../packages/contracts/graph/src/operations.ts";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import TraceTree from "../plugins/ui/trace-tree/src/browser.tsx";
import { EventTrace } from "../plugins/page/logs/src/event-detail.tsx";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const str = (value: ReactNode): string => (typeof value === "string" ? value : "");
const text = (value: ReactNode): string =>
  typeof value === "string" || typeof value === "number" ? String(value).replace(/\u00a0/g, " ") : "";

type TraceStubProps = {
  children?: ReactNode;
  variant?: string;
  copyValue?: string;
  icon?: string;
  title?: string;
  description?: ReactNode;
  className?: string;
  content?: ReactNode;
  code?: string;
  value?: string;
  label?: string;
  name?: string;
  size?: number;
  "aria-hidden"?: boolean;
  badge?: ReactNode;
  actions?: ReactNode;
};
const STUBS: Record<string, (props: TraceStubProps) => ReactElement> = {
  "ui.alert": (p) => createElement("div", { "data-alert": "1" }, p.children),
  "ui.badge": (p) => createElement("span", { "data-badge": str(p.variant) }, p.children),
  "ui.button": (p) =>
    createElement(
      "button",
      {
        "data-button": "1",
        "data-copy": p.copyValue === undefined ? "" : "1",
        "data-icon": str(p.icon),
      },
      p.children,
    ),
  "ui.card": (p) =>
    createElement(
      "section",
      {
        "data-card": str(p.title),
        "data-description": text(p.description),
        className: str(p.className),
      },
      p.description !== undefined ? text(p.description) : null,
      p.content,
      p.children,
    ),
  "ui.code-frame": (p) => createElement("pre", { "data-code": "1" }, str(p.code)),
  "ui.copy-key": (p) => createElement("span", { "data-copy-key": str(p.value) }, str(p.label)),
  "ui.definition-list": () => createElement("dl", { "data-definition-list": "1" }),
  "ui.icon": (p) => createElement("svg", { "data-icon": str(p.name), "data-size": String(p.size) }),
  "ui.input": (p) => createElement("input", { "aria-hidden": String(p["aria-hidden"] === true) }),
  "ui.page-loading": (p) => createElement("div", { "data-testid": "page-loading-strip", "aria-label": str(p.label) }),
  "ui.page-header": (p) =>
    createElement(
      "header",
      { "data-page-header": str(p.title) },
      createElement("div", { "data-page-badge": "1" }, p.badge),
      createElement("div", { "data-page-actions": "1" }, p.actions),
    ),
};

const traceLabels = new Map([
  ["operations.invoke", { en: { title: "operations.invoke" }, ru: { title: "operations.invoke" } }],
]);

function context(invoke: UiComponentContext["invoke"], operations: readonly string[]): UiComponentContext {
  const ctx: UiComponentContext = {
    instanceId: "alx-5551",
    componentId: "test",
    operations: operations.map((name) => {
      const locales = traceLabels.get(name);
      return { name, owner: name.split(".")[0] ?? "test", description: name, ...(locales ? { locales } : {}) };
    }),
    invoke,
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    hasReactComponent: (id) => id === "ui.trace-tree" || Object.hasOwn(STUBS, id),
    component: (id) => (props: object) => {
      if (id === "ui.trace-tree") {
        return createElement(TraceTree, {
          context: ctx,
          props: props as NonNullable<Parameters<typeof TraceTree>[0]["props"]>,
        });
      }
      const stub = STUBS[id];
      if (!stub) throw new Error(`missing stub ${id}`);
      return stub(props as TraceStubProps);
    },
  };
  return ctx;
}

function russianTemplate(
  dictionaries: Readonly<Record<string, Readonly<Record<string, string>>>>,
  key: string,
  values?: Readonly<Record<string, string | number>>,
): string {
  const count = values?.count === undefined ? undefined : Number(values.count);
  for (const language of ["ru", "en"]) {
    const dictionary = dictionaries[language];
    if (!dictionary) continue;
    if (count !== undefined) {
      const plural = dictionary[`${key}_${new Intl.PluralRules(language).select(count)}`];
      if (plural !== undefined) return plural;
    }
    const exact = dictionary[key];
    if (exact !== undefined) return exact;
  }
  return key;
}
function fillTemplate(template: string, values?: Readonly<Record<string, string | number>>): string {
  return template.replace(/{{\s*([\w-]+)\s*}}/g, (match, name: string) =>
    values && Object.hasOwn(values, name) ? String(values[name]) : match,
  );
}

function russianLocalization(): Localization {
  return {
    language: () => "ru",
    languages: () => ["ru", "en"],
    select: () => undefined,
    subscribe: () => () => undefined,
    translate: (_namespace, dictionaries, key, values) =>
      fillTemplate(russianTemplate(dictionaries, key, values), values),
  };
}

const SPANS = [
  {
    spanId: "root-span",
    traceId: "trace-1",
    span: "operations.invoke",
    startOffsetMs: 0,
    durationMs: 9.57,
    status: "ok" as const,
  },
  {
    spanId: "child-span",
    traceId: "trace-1",
    parentSpanId: "root-span",
    span: "workspace.state.read",
    startOffsetMs: 1,
    durationMs: 2.5,
    status: "ok" as const,
  },
];

void test("copy button ignores a redundant icon prop and keeps one glyph beside its single-line label", () => {
  const buttonContext = context(() => Promise.reject(new Error("Unexpected invocation")), []);
  const html = renderToStaticMarkup(
    createElement(ButtonPlugin, {
      context: buttonContext,
      props: { variant: "outline", copyValue: '{"spans":[]}', icon: "copy", children: "Копировать JSON" },
    }),
  );
  assert.equal((html.match(/<svg/g) ?? []).length, 1);
  assert.match(html, /data-icon="copy"/);
  assert.match(html, /data-icon="copy" data-size="12"><\/svg><span>Копировать JSON<\/span>/);
  assert.doesNotMatch(html, /Копировать JSON<\/span><\/span>/);
});

void test("trace tree stacks the span tree above the selected span inspector at full width", () => {
  const html = renderToStaticMarkup(
    createElement(TraceTree, {
      context: context(() => Promise.resolve({}), ["ui.card"]),
      props: {
        spans: SPANS,
        complete: true,
        labels: {
          empty: "Нет данных",
          incomplete: "Нет данных",
          duration: "Длительность",
          self: "Собственное время",
          share: "Доля",
          error: "Ошибка",
          operation: "Операция",
          child: "Дочерний спан",
        },
      },
    }),
  );
  document.body.innerHTML = html;
  const cards = [...document.querySelectorAll<HTMLElement>("[data-card]")];
  const treeCard = cards.find((card) => card.dataset.card === "Span tree");
  const inspectorCard = cards.find((card) => card.dataset.card === "operations.invoke");
  assert.ok(treeCard);
  assert.ok(inspectorCard);
  const stack = treeCard.parentElement;
  assert.equal(stack, inspectorCard.parentElement);
  assert.ok(stack);
  assert.match(stack.className, /\bflex\b/);
  assert.match(stack.className, /\bflex-col\b/);
  assert.doesNotMatch(stack.className, /grid-cols/);
  assert.equal(
    treeCard.compareDocumentPosition(inspectorCard) & Node.DOCUMENT_POSITION_FOLLOWING,
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  assert.doesNotMatch(inspectorCard.className, /\bsticky\b/);
});

const TRACE_EVENT = {
  seq: 1,
  id: "evt-1",
  topic: "operation.receipt",
  occurredAt: "2026-12-26T12:00:00Z",
  payload: {
    operation: "operations.invoke",
    outcome: "success",
    durationMs: 3.92,
    spanId: "root-span",
    traceId: "trace-1",
  },
};

function TraceHarness({ context: ctx }: { readonly context: UiComponentContext }): ReactElement {
  return createElement(EventTrace, {
    context: ctx,
    id: "evt-1",
    catalog: { "operation.receipt": "Чек события" },
  });
}

function assertTraceDurations(host: HTMLElement): void {
  const badge = host.querySelector<HTMLElement>('[data-page-badge="1"]');
  const summary = host.querySelector<HTMLElement>('[data-testid="trace-summary"]');
  assert.ok(badge);
  assert.ok(summary);
  const durationCard = summary.querySelector<HTMLElement>('[data-card="Длительность"]');
  assert.ok(durationCard);
  const headerDuration = text(badge.textContent);
  const summaryDuration = durationCard.dataset.description ?? "";
  assert.ok(headerDuration.includes("9,57 мс"), headerDuration);
  assert.ok(summaryDuration.includes("9,57 мс"), summaryDuration);
  assert.ok(!headerDuration.includes("3,92"), headerDuration);
  assert.ok(text(summary.textContent).includes("9,57 мс"));
  assert.ok(text(host.querySelector('[data-card="Дерево спанов"]')?.textContent).includes("9,57 мс"));
}

function assertTraceStack(host: HTMLElement): void {
  const treeCard = host.querySelector<HTMLElement>('[data-card="Дерево спанов"]');
  const inspectorCard = host.querySelector<HTMLElement>('[data-card="operations.invoke"]');
  assert.ok(treeCard);
  assert.ok(inspectorCard);
  assert.equal(treeCard.parentElement, inspectorCard.parentElement);
  assert.match(treeCard.parentElement?.className ?? "", /\bflex-col\b/);
}

function assertCopyJson(host: HTMLElement): void {
  const copy = host.querySelector<HTMLButtonElement>('[data-page-actions="1"] [data-copy="1"]');
  assert.ok(copy);
  assert.equal(text(copy.textContent), "Копировать JSON");
  assert.equal(copy.dataset.icon, "");
}

void test("event trace header duration matches the trace summary and root span while copy JSON stays single-line", async () => {
  installLocalization(russianLocalization());
  const invoke: UiComponentContext["invoke"] = (name) =>
    Promise.resolve(name === eventsTraceOperation.name ? { spans: SPANS, complete: true } : { items: [TRACE_EVENT] });
  try {
    let host: HTMLElement | undefined;
    await SharedReact.act(async () => {
      host = mountReactComponent(TraceHarness, context(invoke, ["events.list", "events.trace", "operations.invoke"]));
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    assert.ok(host);
    assertTraceDurations(host);
    assertTraceStack(host);
    assertCopyJson(host);
  } finally {
    installLocalization(undefined);
  }
});
