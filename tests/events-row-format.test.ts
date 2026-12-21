import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import FilterBarPlugin from "../plugins/ui/filter-bar/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import SkeletonPlugin from "../plugins/ui/skeleton/src/browser.tsx";
import EventsView from "../plugins/view/logs/src/events.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type InputProps = NonNullable<Parameters<typeof InputPlugin>[0]["props"]>;
const InputRow = (p: Parameters<typeof InputPlugin>[0]) => {
  const { onChange, ...rest } = (p.props ?? {}) as Record<string, unknown>;
  return InputPlugin({ ...p, props: { ...rest, onInput: onChange } as InputProps });
};
const lookup = createComponentLookup(
  new Map([
    ["ui.alert", { render: AlertPlugin, framework: "react" }],
    ["ui.badge", { render: BadgePlugin, framework: "react" }],
    ["ui.button", { render: ButtonPlugin, framework: "react" }],
    ["ui.card", { render: CardPlugin, framework: "react" }],
    ["ui.disclosure", { render: DisclosurePlugin, framework: "react" }],
    ["ui.filter-bar", { render: FilterBarPlugin, framework: "react" }],
    ["ui.icon", { render: IconPlugin, framework: "react" }],
    ["ui.input", { render: InputRow, framework: "react" }],
    ["ui.page-header", { render: PageHeaderPlugin, framework: "react" }],
    ["ui.skeleton", { render: SkeletonPlugin, framework: "react" }],
  ]),
);

const OPS = [
  { name: "events.list", owner: "events-operations", description: "List events" },
  { name: "graph.show", owner: "graph-operations", description: "Show node" },
];

const RAW_REL = "depends_on:cmp-entity-task:cmp-graph";
const REL_EVENT = {
  seq: 2,
  id: "req-1:0",
  topic: "relation.created",
  entityId: RAW_REL,
  summary: RAW_REL,
  actor: "alice",
  occurredAt: "2026-12-21T10:30:00Z",
};
const COLON_EVENT = {
  seq: 1,
  id: "req-2:0",
  topic: "entity.created",
  entityType: "component",
  entityId: "cmp-api",
  summary: "api:v1:beta",
  actor: "alice",
  occurredAt: "2026-12-21T10:00:00Z",
};
const NODES: Readonly<Record<string, string>> = {
  "cmp-entity-task": "Task Entity",
  "cmp-graph": "Graph Core",
};

const flush = () => new Promise((r) => setTimeout(r, 20));
async function mountEvents(invoke: UiComponentContext["invoke"]): Promise<HTMLElement> {
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = mountReactComponent(EventsView, {
      instanceId: "ev-format",
      componentId: "view.events",
      operations: OPS,
      invoke,
      signal: new AbortController().signal,
      renderBlock: () => document.createElement("div"),
      renderComponent: () => Promise.resolve(document.createElement("div")),
      component: lookup,
    });
    await flush();
  });
  assert.ok(el);
  return el;
}

const field = (input: unknown, key: "search" | "id") => {
  const v = (input as Record<string, unknown> | undefined)?.[key];
  return typeof v === "string" ? v : "";
};
const filterEvents = (search: string) => {
  const q = search.toLowerCase();
  const all = [REL_EVENT, COLON_EVENT];
  return q ? all.filter((e) => [e.topic, e.summary, e.entityId].some((v) => v.toLowerCase().includes(q))) : all;
};
const makeInvoke =
  (calls: Array<[string, unknown]>, failRef: { fail: boolean }): UiComponentContext["invoke"] =>
  (name, input) => {
    calls.push([name, input]);
    if (name === "events.list") return Promise.resolve({ items: filterEvents(field(input, "search")) });
    if (name === "graph.show") {
      const id = field(input, "id");
      if (failRef.fail && id === "cmp-entity-task") return Promise.reject(new Error("transient"));
      const title = NODES[id];
      return Promise.resolve(title ? { status: "found", id, title } : { status: "unknown" });
    }
    return Promise.resolve({ items: [] });
  };

const fmt = (lang: string) =>
  new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" }).format(new Date(REL_EVENT.occurredAt));

async function checkSearch(el: HTMLElement, calls: Array<[string, unknown]>) {
  const input = el.querySelector<HTMLInputElement>("input");
  assert.ok(input);
  await SharedReact.act(async () => {
    input.value = "Task Entity";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await flush();
  });
  assert.equal(el.querySelectorAll("section.ui-card").length, 1);
  assert.ok(el.textContent.includes("depends on: Task Entity → Graph Core"));
  assert.ok(calls.some(([n, i]) => n === "events.list" && field(i, "search") === "cmp-entity-task"));
}

void test("EventsView resolves standard relation events via graph.show, keeps raw ID, skips non-relations", async () => {
  const [prior, pref, lang] = [localization(), localStorage.getItem("madarch.language"), document.documentElement.lang];
  const calls: Array<[string, unknown]> = [];
  try {
    localStorage.setItem("madarch.language", "ru");
    await bootLocalization({});
    const ruEl = await mountEvents(makeInvoke(calls, { fail: false }));
    const [h0, h1] = ruEl.querySelectorAll("section.ui-card h3");
    assert.ok(h0 && h1);
    assert.equal(h0.textContent, "depends on: Task Entity → Graph Core");
    assert.equal(h1.textContent, "api:v1:beta");
    assert.match(h0.className, /\[overflow-wrap:anywhere\]/);
    assert.match(h0.className, /\bmin-w-0\b/);
    assert.ok(ruEl.textContent.includes(RAW_REL));
    assert.deepEqual(
      calls.filter(([n]) => n === "graph.show"),
      [
        ["graph.show", { id: "cmp-entity-task", include: [] }],
        ["graph.show", { id: "cmp-graph", include: [] }],
      ],
    );
    assert.equal(ruEl.querySelector("time")?.textContent, fmt("ru"));
    await checkSearch(ruEl, calls);
    localStorage.setItem("madarch.language", "en");
    await bootLocalization({});
    const enEl = await mountEvents(makeInvoke([], { fail: false }));
    assert.equal(enEl.querySelector("time")?.textContent, fmt("en"));
  } finally {
    installLocalization(prior);
    document.documentElement.lang = lang;
    if (pref === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", pref);
  }
});

void test("EventsView does not cache lookup failure and retries on Refresh", async () => {
  const [failRef, calls] = [{ fail: true }, [] as Array<[string, unknown]>];
  const el = await mountEvents(makeInvoke(calls, failRef));
  assert.equal(el.querySelector("section.ui-card h3")?.textContent, "depends on: cmp-entity-task → Graph Core");
  failRef.fail = false;
  const refresh = [...el.querySelectorAll("button")].find((b) => /Refresh|Обновить/.test(b.textContent));
  assert.ok(refresh);
  await SharedReact.act(async () => {
    refresh.click();
    await flush();
  });
  assert.equal(el.querySelector("section.ui-card h3")?.textContent, "depends on: Task Entity → Graph Core");
  assert.equal(calls.filter(([n, i]) => n === "graph.show" && field(i, "id") === "cmp-entity-task").length, 2);
});
