import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { buildRootContext } from "../plugins/interface/web/src/workspace-node-hooks.ts";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import SkeletonPlugin from "../plugins/ui/skeleton/src/browser.tsx";
import TextareaPlugin from "../plugins/ui/textarea/src/browser.tsx";
import GlossaryView from "../plugins/view/glossary/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { createRoot } = __modules["react-dom/client"] as {
  readonly createRoot: (el: Element) => { render(node: unknown): void; unmount(): void };
};
type Call = { op: string; input: unknown };
type MountOpts = {
  readonly invoke: (name: string, input: unknown) => Promise<unknown>;
  readonly calls?: Call[];
  readonly inputAsOnInput?: boolean;
};
const OPS: readonly OperationDescriptor[] = [
  {
    name: "glossary-term.list",
    owner: "glossary-term",
    description: "glossary-term.list",
    collection: { space: "Entities", label: "Glossary", columns: ["title"] },
  },
  { name: "glossary-term.schema", owner: "glossary-term", description: "glossary-term.schema" },
  { name: "glossary-term.get", owner: "glossary-term", description: "glossary-term.get" },
  { name: "glossary-term.create", owner: "glossary-term", description: "glossary-term.create" },
];
const WIDGETS = Object.entries({
  "ui.alert": AlertPlugin,
  "ui.badge": BadgePlugin,
  "ui.button": ButtonPlugin,
  "ui.field-label": FormPlugin,
  "ui.form": FormPlugin,
  "ui.input": InputPlugin,
  "ui.page-header": PageHeaderPlugin,
  "ui.sheet": SheetPlugin,
  "ui.skeleton": SkeletonPlugin,
  "ui.textarea": TextareaPlugin,
  "view.glossary": GlossaryView,
});
const REPLIES: Readonly<Record<string, unknown>> = {
  "glossary-term.schema": {
    fields: ["identifier", "name"],
    fieldRules: { identifier: { type: "text" } },
    relations: { out: ["defines"] },
  },
  "glossary-term.get": { outgoing: [], incoming: [] },
};
const findBtn = (root: ParentNode, label: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent === label);
const flush = () =>
  SharedReact.act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
function makeI18n(): Localization {
  return {
    language: () => "en",
    languages: () => ["ru", "en"],
    select: () => undefined,
    subscribe: () => () => undefined,
    translate: (_ns, dicts, key, vals) =>
      (dicts.en?.[key] ?? key).replace(/{{\s*([\w-]+)\s*}}/g, (m, k: string) =>
        vals && Object.hasOwn(vals, k) ? String(vals[k]) : m,
      ),
  };
}
function makeGlossarySlots(inputAsOnInput: boolean) {
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  const wrapped = (p: Parameters<typeof InputPlugin>[0]) => {
    const { onChange, ...rest } = (p.props ?? {}) as Record<string, unknown>;
    return InputPlugin({ ...p, props: { ...rest, onInput: onChange } as never });
  };
  const renderFor = (id: string, render: (typeof WIDGETS)[number][1]) =>
    id === "ui.input" && inputAsOnInput ? wrapped : render;
  return loadSlots(
    WIDGETS.map(([id, render], i) => ({
      ...react,
      url: `/c${String(i)}.js`,
      componentId: id,
      render: renderFor(id, render),
    })),
  );
}
async function mountGlossary(opts: MountOpts) {
  installLocalization(makeI18n());
  const slots = makeGlossarySlots(Boolean(opts.inputAsOnInput));
  const calls = opts.calls ?? [];
  const invoke = (name: string, input: unknown) => {
    calls.push({ op: name, input });
    return opts.invoke(name, input);
  };
  const extra = { route: ["glossary"], pages: [], reload: () => undefined };
  const ctx = buildRootContext(
    slots,
    "view.glossary",
    { operations: OPS, signal: new AbortController().signal },
    invoke,
    extra,
  );
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await SharedReact.act(async () => {
    const view = SharedReact.createElement(slots.component("view.glossary"), { context: ctx });
    root.render(SharedReact.createElement(UiRuntimeContext.Provider, { value: ctx }, view));
    await new Promise((r) => setTimeout(r, 15));
  });
  const stop = async () => {
    await SharedReact.act(() => {
      root.unmount();
    });
    host.remove();
    history.replaceState(null, "", "#glossary");
    installLocalization(undefined);
  };
  return { host, stop };
}

void test("glossary paginates past 500 terms, shows total 501, and searches term 501", async () => {
  const allTerms = Array.from({ length: 501 }, (_, i) => ({
    id: `t-${String(i + 1).padStart(3, "0")}`,
    identifier: `T-${String(i + 1).padStart(3, "0")}`,
    name: i === 500 ? "Zeta501UniqueTerm" : `Term ${String(i + 1)}`,
    definition: `Definition ${String(i + 1)}`,
    status: "active",
  }));
  const calls: Call[] = [];
  const invoke = (name: string, input: unknown) => {
    if (name !== "glossary-term.list") return Promise.resolve(REPLIES[name] ?? {});
    const req = (input ?? {}) as { offset?: number; limit?: number };
    const [offset, limit] = [req.offset ?? 0, Math.min(req.limit ?? 100, 500)];
    return Promise.resolve({ items: allTerms.slice(offset, offset + limit), total: allTerms.length });
  };
  const view = await mountGlossary({ calls, invoke, inputAsOnInput: true });
  try {
    const offsets = calls
      .filter((c) => c.op === "glossary-term.list")
      .map((c) => (c.input as { offset: number }).offset);
    assert.deepEqual(offsets, [0, 500]);
    assert.ok(view.host.textContent.includes("501"));
    const search = view.host.querySelector<HTMLInputElement>('input[type="search"]');
    assert.ok(search);
    await SharedReact.act(() => {
      search.value = "Zeta501UniqueTerm";
      search.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    assert.ok(view.host.textContent.includes("Zeta501UniqueTerm"));
    assert.equal(view.host.textContent.includes("Term 1"), false);
  } finally {
    await view.stop();
  }
});

const RACE_TERMS = [
  { id: "a", identifier: "T-A", name: "Term Alpha", definition: "A", status: "active" },
  { id: "b", identifier: "T-B", name: "Term Beta", definition: "B", status: "active" },
  { id: "c", identifier: "T-C", name: "Term Gamma", definition: "C", status: "active" },
  { id: "d", identifier: "T-D", name: "Term Delta", definition: "D", status: "active" },
];
type PendingMap = Map<string, ReturnType<typeof deferred<unknown>>[]>;
async function resolveNext(pending: PendingMap, id: string, idx: number, value: unknown): Promise<void> {
  await SharedReact.act(async () => {
    pending.get(id)?.[idx]?.resolve(value);
    await Promise.resolve();
  });
  await flush();
}
async function runRaceChecks(host: Element, pending: PendingMap): Promise<void> {
  await SharedReact.act(() => {
    [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Term Alpha"))?.click();
  });
  assert.ok(document.body.textContent.includes("Loading relations…"));
  const alphaOut = [
    { id: "e1", relationType: "relatesTo", toId: "b" },
    { id: "e2", relationType: "relatesTo", toId: "c" },
  ];
  await resolveNext(pending, "a", 0, { outgoing: alphaOut, incoming: [] });
  assert.ok(findBtn(document.body, "Term Gamma"));
  await SharedReact.act(() => {
    findBtn(document.body, "Term Beta")?.click();
  });
  assert.ok(
    document.body.textContent.includes("Term Beta") && document.body.textContent.includes("Loading relations…"),
  );
  assert.equal(findBtn(document.body, "Term Gamma"), undefined);
  await SharedReact.act(() => {
    findBtn(document.body, "Back")?.click();
  });
  assert.ok(document.body.textContent.includes("Loading relations…"));
  await resolveNext(pending, "b", 0, { outgoing: [{ id: "e3", relationType: "relatesTo", toId: "d" }], incoming: [] });
  assert.ok(document.body.textContent.includes("Loading relations…"));
  assert.equal(findBtn(document.body, "Term Delta"), undefined);
  await resolveNext(pending, "a", 1, { outgoing: [{ id: "e4", relationType: "relatesTo", toId: "b" }], incoming: [] });
  assert.ok(findBtn(document.body, "Term Beta"));
  assert.equal(document.body.textContent.includes("Loading relations…"), false);
}
void test("glossary detail drawer hides stale links and drops late responses on jump A -> B", async () => {
  const pending: PendingMap = new Map();
  const invoke = (name: string, input: unknown) => {
    if (name === "glossary-term.list") return Promise.resolve({ items: RACE_TERMS, total: RACE_TERMS.length });
    if (name !== "glossary-term.get") return Promise.resolve(REPLIES[name] ?? {});
    const d = deferred<unknown>();
    const id = (input as { id: string }).id;
    pending.set(id, [...(pending.get(id) ?? []), d]);
    return d.promise;
  };
  const view = await mountGlossary({ invoke });
  try {
    await runRaceChecks(view.host, pending);
  } finally {
    await view.stop();
  }
});
