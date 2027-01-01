import "./dom.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { ReactElement, ReactNode, createElement as reactCreateElement, useEffect as reactUseEffect } from "react";
import {
  hashHref,
  type UiPageDefinition,
  type UiComponentContext,
  type UiReactComponent,
  type UiShellProps,
} from "../packages/contracts/ui/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { deferReactComponent, UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots, type BrowserContribution } from "../plugins/interface/web/src/slots.ts";
import { WorkspaceApp } from "../plugins/interface/web/src/workspace-app.tsx";
import { diffSnapshot } from "../plugins/interface/web/src/build-prebuilt.ts";
import { workspaceLoaderScript } from "../plugins/interface/web/src/workspace-loader.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface ReactApi {
  readonly act: (cb: () => void | Promise<void>) => Promise<void>;
  readonly createElement: typeof reactCreateElement;
  readonly useEffect: typeof reactUseEffect;
  readonly useState: <T>(initial: T) => [T, (next: T | ((prev: T) => T)) => void];
}
interface ReactDomClientApi {
  readonly createRoot: (c: Element) => { readonly render: (el: ReactElement) => void; readonly unmount: () => void };
}
const { act, createElement, useEffect, useState } = __modules.react as ReactApi;
const { createRoot } = __modules["react-dom/client"] as ReactDomClientApi;

const makePageDef = (id: string, prefix: string, componentId: string): UiPageDefinition => ({
  id,
  title: id,
  route: { prefix },
  ...(prefix === "main" ? { defaultRoute: { priority: 10 } } : {}),
  nodes: [{ instanceId: `${id}-body`, componentId }],
});

const shellContrib = (version: string, render: UiReactComponent): BrowserContribution => ({
  slot: "component",
  version,
  url: `/ui/shell.js?v=${version}`,
  componentId: "ui.shell",
  framework: "react",
  render,
});

const pageContrib = (
  id: string,
  prefix: string,
  version: string,
  render?: { notAFunction: true },
): BrowserContribution => ({
  slot: "page",
  version,
  url: `/ui/${id}.js?v=${version}`,
  pageId: id,
  page: makePageDef(id, prefix, "ui.editor"),
  ...(render !== undefined ? { render: render as never } : {}),
});

const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 15));
  });

function makeEditor(onMount: () => void): UiReactComponent {
  return function Editor() {
    const [filter, setFilter] = useState("open");
    useEffect(() => {
      onMount();
    }, []);
    return createElement(
      "div",
      { "data-testid": "editor" },
      createElement("input", { "data-testid": "draft-input", defaultValue: "init" }),
      createElement(
        "button",
        {
          "data-testid": "filter-btn",
          onClick: () => {
            setFilter("closed");
          },
        },
        filter,
      ),
    );
  };
}

function makeWorkspaceFixture(onMount: () => void) {
  const makeShell =
    (label: string): UiReactComponent<UiShellProps> =>
    ({ props }) =>
      createElement(
        "div",
        null,
        createElement("span", { "data-testid": "shell-v" }, label),
        props?.children as ReactNode,
      );
  const slots = loadSlots([
    shellContrib("1.0.0", makeShell("V1")),
    {
      slot: "component",
      version: "1.0.0",
      url: "/ui/ed.js",
      componentId: "ui.editor",
      framework: "react",
      render: makeEditor(onMount),
    },
    pageContrib("page.main", "main", "1.0.0"),
    pageContrib("page.other", "other", "1.0.0"),
  ]);
  return { slots, ShellV2: makeShell("V2") };
}

function assertDraftPreserved(host: HTMLElement) {
  assert.equal((host.querySelector('[data-testid="draft-input"]') as HTMLInputElement).value, "unsaved draft");
  assert.equal(host.querySelector('[data-testid="filter-btn"]')?.textContent, "closed");
}

async function editAndAssertUpdates(
  host: HTMLElement,
  slots: ReturnType<typeof loadSlots>,
  ShellV2: UiReactComponent,
  getMounts: () => number,
) {
  await act(() => {
    (host.querySelector('[data-testid="draft-input"]') as HTMLInputElement).value = "unsaved draft";
    (host.querySelector('[data-testid="filter-btn"]') as HTMLButtonElement).click();
  });
  await act(() => {
    slots.update([shellContrib("1.0.1", ShellV2)]);
  });
  assert.equal(host.querySelector('[data-testid="shell-v"]')?.textContent, "V2");
  assert.equal(getMounts(), 1);
  assertDraftPreserved(host);
  await act(() => {
    slots.update([pageContrib("page.other", "other", "1.0.1")]);
  });
  await flush();
  assert.equal(getMounts(), 1);
  assertDraftPreserved(host);
  const working = slots.pages.get("page.main");
  slots.update([pageContrib("page.main", "main", "1.0.2", { notAFunction: true })]);
  assert.equal(slots.pages.get("page.main"), working);
}

void test("updating ui.shell and unrelated page slots keeps active page mounted with draft and filter intact", async () => {
  const origFetch = globalThis.fetch;
  const origUrl = location.href;
  globalThis.fetch = Object.assign(() => Promise.resolve(Response.json([])), { preconnect: origFetch.preconnect });
  let mounts = 0;
  const { slots, ShellV2 } = makeWorkspaceFixture(() => {
    mounts += 1;
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    history.replaceState(history.state, "", hashHref("main"));
    await act(() => {
      root.render(createElement(WorkspaceApp, { slots, rootComponentId: "ui.shell" }));
    });
    await flush();
    await editAndAssertUpdates(host, slots, ShellV2, () => mounts);
  } finally {
    await act(() => {
      root.unmount();
    });
    host.remove();
    globalThis.fetch = origFetch;
    history.replaceState(history.state, "", origUrl);
  }
});

type RuntimeEntry =
  | BrowserContribution
  | { readonly slot: "page"; readonly pageId: string; readonly page: UiPageDefinition; readonly url: string }
  | { readonly slot: "component"; readonly componentId: string; readonly url: string };

function replaceEventSource(events: EventTarget): () => void {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "EventSource");
  const EventSourceFixture = class {
    addEventListener = events.addEventListener.bind(events);
  };
  Object.defineProperty(globalThis, "EventSource", { configurable: true, writable: true, value: EventSourceFixture });
  return () => {
    if (saved) Object.defineProperty(globalThis, "EventSource", saved);
    else Reflect.deleteProperty(globalThis, "EventSource");
  };
}

async function loadGeneratedRuntime(dir: string) {
  const script = workspaceLoaderScript([], "ui.shell");
  const body = script
    .split("\n")
    .filter((l) => !l.startsWith("import ") && !l.startsWith("Promise.all("))
    .join("\n");
  const modPath = path.join(dir, "runtime.mjs");
  const registry = new URL("../plugins/interface/web/src/react-registry.tsx", import.meta.url).href;
  fs.writeFileSync(
    modPath,
    `import { deferReactComponent } from ${JSON.stringify(registry)};\n${body}\nexport { loadItem, attachLiveReload };\n`,
  );
  return (await import(modPath)) as {
    attachLiveReload: (
      handle: { applyUpdate: (c: readonly BrowserContribution[]) => void },
      loaded: readonly RuntimeEntry[],
    ) => void;
  };
}

function writeRuntimeFixtures(dir: string) {
  const files = {
    v1: path.join(dir, "v1.mjs"),
    v2: path.join(dir, "v2.mjs"),
    badPage: path.join(dir, "bad-page.mjs"),
    goodPage: path.join(dir, "good-page.mjs"),
  };
  fs.writeFileSync(files.v1, 'export default function BadgeV1() { return "V1"; }\n');
  fs.writeFileSync(files.v2, 'export default function BadgeV2() { return "V2"; }\n');
  fs.writeFileSync(files.badPage, "export default { notAFunction: true };\n");
  fs.writeFileSync(files.goodPage, 'export default function GoodPage() { return "OK"; }\n');
  return files;
}

async function assertPageMetadataUpdates(
  initial: { pageId: string; url: string; page: UiPageDefinition },
  emit: (type: string, payload: object | undefined) => void,
  applied: readonly BrowserContribution[],
) {
  let previous = { ...initial, slot: "page" as const, version: "1.0.0" };
  for (const [revision, title] of [
    "First template",
    "Second template",
    initial.page.title ?? initial.page.id,
  ].entries()) {
    const next = { ...previous, page: { ...previous.page, title } };
    const event = diffSnapshot(new Map([["page:p1", previous]]), [next], revision + 2);
    assert.deepEqual(event?.changed, [next]);
    emit("ui-update", event);
    await flush();
    const updated = applied.at(-1);
    assert.equal(updated?.slot === "page" && updated.page?.title, title);
    previous = next;
  }
}

void test("live reload runtime rejects non-function page export via real import and drops out-of-order stale updates", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-hot-runtime-"));
  const files = writeRuntimeFixtures(dir);
  const events = new EventTarget();
  const origErr = console.error;
  const applied: BrowserContribution[] = [];
  let errors = 0;
  const restoreEventSource = replaceEventSource(events);
  try {
    console.error = () => {
      errors += 1;
    };
    const rt = await loadGeneratedRuntime(dir);
    const initPage = {
      slot: "page" as const,
      pageId: "p1",
      page: makePageDef("p1", "p1", "ui.ed"),
      url: files.goodPage,
    };
    const initBadge = { slot: "component" as const, componentId: "ui.b", url: files.v1 };
    rt.attachLiveReload({ applyUpdate: (c) => applied.push(...c) }, [initPage, initBadge]);
    const emit = (type: string, payload: object | undefined) => {
      events.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(payload) }));
    };
    emit("ui-update", { revision: 1, changed: [{ ...initPage, url: files.badPage }], removed: [] });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(applied.length, 0);
    assert.ok(errors > 0);
    await assertPageMetadataUpdates(initPage, emit, applied);
    emit("ui-update", { revision: 2, changed: [{ ...initBadge, url: `${files.v1}?slow=1` }], removed: [] });
    emit("ui-update", { revision: 3, changed: [{ ...initBadge, url: files.v2 }], removed: [] });
    await new Promise((r) => setTimeout(r, 40));
    const badgeUpdates = applied.filter((u) => u.slot === "component").filter((u) => u.componentId === "ui.b");
    assert.equal(badgeUpdates[badgeUpdates.length - 1]?.url, files.v2);
  } finally {
    restoreEventSource();
    console.error = origErr;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const lazyEditor = (version: string, render: UiReactComponent): BrowserContribution => ({
  slot: "component",
  version,
  componentId: "ui.editor",
  framework: "react",
  url: `/ui/ed.js?v=${version}`,
  render,
});

function registryContext(componentId: string, instanceId: string): UiComponentContext {
  return {
    componentId,
    instanceId,
    operations: [],
    invoke: () => Promise.reject(new Error("Unexpected registry fixture invocation")),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: () => () => null,
  };
}

function brokenEditorFixture() {
  const { slots } = makeWorkspaceFixture(() => {});
  const Editor = slots.component("ui.editor");
  const context = registryContext("fixture", "fixture");
  let loads = 0;
  slots.update([
    lazyEditor(
      "1.0.1",
      deferReactComponent("ui.editor", () => {
        loads += 1;
        return Promise.resolve({ invalid: true });
      }),
    ),
  ]);
  return { slots, Editor, context, getLoads: () => loads };
}

void test("an invalid deferred export recovers after a registry update", async () => {
  const { slots, Editor, context, getLoads } = brokenEditorFixture();
  assert.equal(getLoads(), 0);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(() => {
      root.render(createElement(UiRuntimeContext.Provider, { value: context }, createElement(Editor)));
    });
    await flush();
    assert.equal(getLoads(), 1);
    assert.ok(host.querySelector('[role="alert"][data-component-id="ui.editor"]'));
    await act(() => {
      slots.update([
        lazyEditor(
          "1.0.2",
          deferReactComponent("ui.editor", () => Promise.resolve(makeEditor(() => {}))),
        ),
      ]);
    });
    await flush();
    assert.ok(host.querySelector('[data-testid="editor"]'));
    assert.equal(host.querySelector('[role="alert"][data-component-id="ui.editor"]'), null);
  } finally {
    await act(() => {
      root.unmount();
    });
    host.remove();
  }
});

async function assertHookReplacements(
  dir: string,
  events: EventTarget,
  source: BrowserContribution,
  host: HTMLElement,
) {
  for (const [version, hooks, expected] of [
    ["2", "const [a] = useState(2); return String(a);", "2"],
    ["3", "const [a] = useState(3); const [b] = useState(4); return String(a + b);", "7"],
  ] as const) {
    const url = path.join(dir, `${version}.mjs`);
    fs.writeFileSync(
      url,
      `import { useState } from ${JSON.stringify(import.meta.resolve("react"))}; export default function Editor() { ${hooks} }`,
    );
    events.dispatchEvent(
      new MessageEvent("ui-update", { data: JSON.stringify({ changed: [{ ...source, version, url }] }) }),
    );
    await flush();
    assert.equal(host.textContent, expected);
  }
}

async function mountEditorForReplacement(root: ReturnType<typeof createRoot>, slots: ReturnType<typeof loadSlots>) {
  const Editor = slots.component("ui.editor");
  await act(() => {
    root.render(
      createElement(UiRuntimeContext.Provider, { value: registryContext("fixture", "fixture") }, createElement(Editor)),
    );
  });
  await flush();
}

void test("successive SSE replacements can change the hooks of a mounted React component", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-hot-hooks-"));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const events = new EventTarget();
  const restoreEventSource = replaceEventSource(events);
  try {
    const rt = await loadGeneratedRuntime(dir);
    const initial = lazyEditor(
      "1",
      deferReactComponent("ui.editor", () => Promise.resolve(makeEditor(() => {}))),
    );
    const slots = loadSlots([initial]);
    rt.attachLiveReload(
      {
        applyUpdate: (items) => {
          slots.update(items);
        },
      },
      [initial],
    );
    await mountEditorForReplacement(root, slots);
    assert.ok(host.querySelector('[data-testid="editor"]'));
    await assertHookReplacements(dir, events, initial, host);
  } finally {
    await act(() => {
      root.unmount();
    });
    host.remove();
    restoreEventSource();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
