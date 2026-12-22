import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization } from "../packages/contracts/i18n/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { buildRootContext } from "../plugins/interface/web/src/workspace-node-hooks.ts";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import {
  GLOSSARY_BINDINGS,
  GLOSSARY_OPS,
  GLOSSARY_SCHEMA_REPLY,
  GLOSSARY_WIDGETS,
  makeGlossaryI18n,
} from "../test-support/glossary-ui-fixture.ts";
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
const REPLIES: Readonly<Record<string, unknown>> = {
  "glossary-term.schema": GLOSSARY_SCHEMA_REPLY,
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
  return {
    promise: new Promise<T>((res) => {
      resolve = res;
    }),
    resolve,
  };
}
function makeGlossarySlots(inputAsOnInput: boolean) {
  const wrapped = (p: Parameters<typeof InputPlugin>[0]) => {
    const { onChange, ...rest } = (p.props ?? {}) as Record<string, unknown>;
    return InputPlugin({ ...p, props: { ...rest, onInput: onChange } as never });
  };
  return loadSlots(
    GLOSSARY_WIDGETS.map(([id, render], i) => ({
      slot: "component",
      version: "1.0.0",
      framework: "react",
      url: `/c${String(i)}.js`,
      componentId: id,
      render: id === "ui.input" && inputAsOnInput ? wrapped : render,
    })),
  );
}
const unmountView = async (root: { unmount(): void }, host: Element) => {
  await SharedReact.act(() => {
    root.unmount();
  });
  host.remove();
  history.replaceState(null, "", "#glossary");
  installLocalization(undefined);
};
async function mountGlossary(opts: MountOpts) {
  installLocalization(makeGlossaryI18n("en"));
  const [slots, calls] = [makeGlossarySlots(Boolean(opts.inputAsOnInput)), opts.calls ?? []];
  const invoke = (name: string, input: unknown) => {
    calls.push({ op: name, input });
    return opts.invoke(name, input);
  };
  const extra = { route: ["glossary"], pages: [], reload: () => undefined };
  const ctx = {
    ...buildRootContext(
      slots,
      "view.glossary",
      { operations: GLOSSARY_OPS, signal: new AbortController().signal },
      invoke,
      extra,
    ),
    props: { glossary: GLOSSARY_BINDINGS },
  };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await SharedReact.act(async () => {
    root.render(
      SharedReact.createElement(
        UiRuntimeContext.Provider,
        { value: ctx },
        SharedReact.createElement(slots.component("view.glossary"), { glossary: GLOSSARY_BINDINGS }),
      ),
    );
    await new Promise((r) => setTimeout(r, 15));
  });
  return { host, stop: () => unmountView(root, host) };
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
    assert.deepEqual(
      calls.filter((c) => c.op === "glossary-term.list").map((c) => (c.input as { offset: number }).offset),
      [0, 500],
    );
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
  await resolveNext(pending, "a", 0, {
    outgoing: [
      { id: "e1", relationType: "relatesTo", toId: "b" },
      { id: "e2", relationType: "relatesTo", toId: "c" },
    ],
    incoming: [],
  });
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
    const [d, id] = [deferred<unknown>(), (input as { id: string }).id];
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
