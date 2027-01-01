import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { z } from "zod";
import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { workspaceUiPlugins } from "../apps/madarch/src/web-plugins.ts";
import { localization } from "../packages/contracts/i18n/src/index.ts";
import type { UiComponentContext, UiModule, UiReactComponentProps } from "../packages/contracts/ui/src/index.ts";
import type { PluginContext } from "../packages/plugin-api/src/index.ts";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ROOT = path.resolve(import.meta.dirname, "..");
const DOM_METHODS = [
  "querySelector",
  "querySelectorAll",
  "getElementById",
  "getElementsByClassName",
  "getElementsByTagName",
  "getElementsByName",
] as const;
const NATIVE_GLOBALS =
  "fetch,Request,Response,Headers,Blob,File,AbortController,AbortSignal,ReadableStream,WritableStream,TransformStream".split(
    ",",
  ) as (keyof typeof globalThis)[];
const NON_COMPONENT_BROWSER = new Set(
  "interface/web,platform/i18n,renderer/markdown,renderer/mermaid,renderer/charts,ui/theme-default"
    .split(",")
    .map((p) => `plugins/${p}`),
);
const EXPECTED_EMPTY: Readonly<Record<string, string>> = {
  "ui.language-switcher": "returns null when @madarch/contract-i18n localization() is not installed",
  "ui.component-inspector": "closed until explicitly opened by keyboard or workspace search",
  "ui.reader-role-switcher": "returns null when no role set is declared for the space",
  "ui.sheet": "closed Radix DialogPrimitive.Portal renders nothing in host until opened",
  "entity.task.move-stage": "returns null when move/stage operations are absent or stages have not loaded",
  "nav.sidebar.pin": "returns null when pin target props are absent",
  "ui.plugin-directory": "returns null until plugin groups are supplied",
  "ui.plugin-switch": "returns null until a switch state is supplied",
  "ui.metadata-line": "returns null when no items or children are supplied",
  "ui.criteria-list": "returns null when no criteria items or empty slot are supplied",
  "ui.record-summary": "returns null when neither summary items nor children are supplied",
  "ui.record-trail": "returns null when no trail items or children are supplied",
};
type RegisteredComponent = { readonly componentId: string; readonly entry: string };
function collectRegisteredComponents(): RegisteredComponent[] {
  const [found, seen] = [[] as RegisteredComponent[], new Set<string>()];
  const noop = (): undefined => undefined;
  const ctx: PluginContext = {
    signal: new AbortController().signal,
    get: () => undefined,
    effect: () => noop,
    provide: (_token, value) => {
      for (const item of (Array.isArray(value) ? value : [value]) as readonly UiModule[]) {
        if (item.slot !== "component" || seen.has(item.componentId)) continue;
        seen.add(item.componentId);
        found.push({ componentId: item.componentId, entry: item.entry });
      }
      return noop;
    },
    log: { log: noop },
    withSpan: (_name, fn) => Promise.resolve(fn()),
  };
  for (const plugin of workspaceUiPlugins().plugins) void plugin.setup(ctx);
  return found.sort((a, b) => a.componentId.localeCompare(b.componentId));
}
function discoverBrowserPackages(): { readonly componentPkgs: string[]; readonly nonUi: number } {
  const [root, componentPkgs] = [path.join(ROOT, "plugins"), [] as string[]];
  let nonUi = 0;
  for (const cat of fs.readdirSync(root).sort()) {
    const dir = path.join(root, cat);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const n of fs.readdirSync(dir).sort()) {
      const rel = `plugins/${cat}/${n}`;
      if (!fs.existsSync(path.join(dir, n, "package.json"))) continue;
      if (!["browser.tsx", "browser.ts"].some((f) => fs.existsSync(path.join(dir, n, "src", f)))) nonUi++;
      else if (!NON_COMPONENT_BROWSER.has(rel)) componentPkgs.push(rel);
    }
  }
  return { componentPkgs, nonUi };
}
function restoreProp(obj: object, key: string, desc: PropertyDescriptor | undefined): void {
  if (desc) Object.defineProperty(obj, key, desc);
  else Reflect.deleteProperty(obj, key);
}
async function withDomEnv<T>(fn: () => Promise<T>): Promise<T> {
  const own = typeof globalThis.document === "undefined";
  const saved = own ? NATIVE_GLOBALS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const) : [];
  if (own) {
    GlobalRegistrator.register();
    for (const [k, desc] of saved) if (desc) Object.defineProperty(globalThis, k, desc);
  }
  try {
    return await fn();
  } finally {
    if (own) await GlobalRegistrator.unregister();
  }
}
type DomMethod = (typeof DOM_METHODS)[number];
type DomQuery = (this: Document, input: string) => ReturnType<Document[DomMethod]>;
const domQuery = z.custom<DomQuery>((value) => typeof value === "function");

function readDomQuery(target: Document, method: DomMethod): DomQuery {
  return domQuery.parse(Reflect.get(target, method));
}

function trackDom(label: string, queries: string[]): () => void {
  const target = document;
  const saved = DOM_METHODS.map(
    (method) => [method, Object.getOwnPropertyDescriptor(target, method), readDomQuery(target, method)] as const,
  );
  for (const [method, , original] of saved) {
    Object.defineProperty(target, method, {
      configurable: true,
      writable: true,
      value(this: Document, input: string) {
        if (this === target) queries.push(`${label}:${method}(${typeof input === "string" ? input : ""})`);
        return original.call(this, input);
      },
    });
  }
  return () => {
    for (const [method, descriptor] of saved) restoreProp(target, method, descriptor);
  };
}

interface StubProps {
  title?: ReactNode;
  breadcrumbs?: ReactNode;
  badge?: ReactNode;
  titleControl?: ReactNode;
  actions?: ReactNode;
  content?: ReactNode;
  children?: ReactNode;
}

function stubComponent(id: string) {
  return (props: object) => {
    const { title, breadcrumbs, badge, titleControl, actions, content, children } = props as StubProps;
    const heading = typeof title === "string" ? React.createElement("span", null, title) : null;
    return React.createElement(
      "div",
      { "data-stub-component": id },
      heading,
      breadcrumbs,
      badge,
      titleControl,
      actions,
      content,
      children,
    );
  };
}
const noopFn = (): undefined => undefined;
const ROWS = { format: "rows", version: 1, rows: [], total: 0, offset: 0, limit: 50, source: "test" };
const EXTRA_PROPS = new Map<string, object>(
  Object.entries({
    "ui.breadcrumb": { items: [{ label: "Home", href: "#home" }] },
    "ui.dialog": { trigger: React.createElement("button", { type: "button" }, "Open"), closeLabel: "Close" },
    "ui.collection-view": { data: ROWS, fields: [], views: [], state: { busy: false }, allowed: [], onIntent: noopFn },
    "ui.view-inspector": { fields: [], visibleColumns: [], settings: {}, onReset: noopFn, onClose: noopFn },
    "ui.view-selector": { views: [] },
    "ui.sequence-view": {
      participants: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
      steps: [{ id: "s1", from: "a", to: "b", order: 1, label: "Call" }],
    },
    "ui.workspace-navigation": { pages: [], views: [], value: { pages: [], views: [] }, onSave: noopFn },
    "ui.offline-action": { offline: true, children: "Action" },
  }),
);
const minimalProps = (id: string) => ({
  title: "Title",
  name: "file-text",
  label: "Label",
  value: "",
  options: [],
  onChange: noopFn,
  items: [],
  ...EXTRA_PROPS.get(id),
});
const makeUiContext = (componentId: string, signal: AbortSignal): UiComponentContext => ({
  instanceId: `iso-${componentId}`,
  componentId,
  operations: [],
  invoke: () => Promise.resolve({ items: [], total: 0 }),
  signal,
  renderBlock: () => document.createElement("div"),
  renderComponent: (node) =>
    Promise.resolve(Object.assign(document.createElement("div"), { dataset: { stubNode: node.componentId } })),
  component: stubComponent,
  route: [""],
  pages: [],
  props: minimalProps(componentId),
  ...(componentId.startsWith("entity.")
    ? { objectCard: { entityKind: "task", id: "iso-1", availableOperations: [], reload: () => undefined } }
    : {}),
});
function assertMountOutcome(componentId: string, host: HTMLElement): void {
  const empty = componentId in EXPECTED_EMPTY && (componentId !== "ui.language-switcher" || !localization());
  if (empty) {
    assert.equal(host.childNodes.length, 0, `${componentId} (${EXPECTED_EMPTY[componentId] ?? ""})`);
    return;
  }
  assert.ok(host.childNodes.length > 0 && host.innerHTML.trim().length > 0, `${componentId} rendered empty DOM`);
}
const entryModule = z.object({
  default: z.custom<React.ComponentType<UiReactComponentProps<object>>>((value) => typeof value === "function"),
});

async function mountComponent(reg: RegisteredComponent, queries: string[]): Promise<void> {
  assert.ok(fs.existsSync(reg.entry), `${reg.componentId} missing registered entry ${reg.entry}`);
  const host = document.body.appendChild(document.createElement("div"));
  const [controller, root, restore] = [new AbortController(), createRoot(host), trackDom(reg.componentId, queries)];
  const context = makeUiContext(reg.componentId, controller.signal);
  try {
    const { default: Comp } = entryModule.parse(await import(reg.entry));
    await act(async () => {
      root.render(React.createElement(Comp, { context, ...(context.props ? { props: context.props } : {}) }));
      await Promise.resolve();
    });
    assertMountOutcome(reg.componentId, host);
  } finally {
    try {
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
      assert.equal(host.childNodes.length, 0, `${reg.componentId} did not clean up DOM on unmount`);
    } finally {
      restore();
      controller.abort();
      host.remove();
    }
  }
}
async function verifyAllRegistered(): Promise<void> {
  const registered = collectRegisteredComponents();
  const pkgs = discoverBrowserPackages();
  assert.ok(pkgs.componentPkgs.length >= 45);
  const regRels = registered.map((item) => path.relative(ROOT, item.entry).replaceAll(path.sep, "/"));
  for (const pkg of pkgs.componentPkgs)
    assert.ok(
      regRels.some((entry) => entry.startsWith(`${pkg}/`)),
      `browser component package ${pkg} missing from workspaceUiPlugins()`,
    );
  assert.ok(pkgs.nonUi >= 60);
  const queries: string[] = [];
  let unhandled = 0;
  const onUnhandled = () => {
    unhandled += 1;
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    for (const reg of registered) await mountComponent(reg, queries);
    assert.deepEqual(queries, [], `unexpected component DOM queries:\n${queries.join("\n")}`);
    assert.equal(unhandled, 0, "unhandled rejections during component mount");
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
}
void describe("isolated component browser boot for registered UI plugins", () => {
  void it("mounts every registered component with observable output or explicit empty state and zero DOM queries", () =>
    withDomEnv(verifyAllRegistered));
  void it("restores document query hooks even when cleanup throws", () =>
    withDomEnv(async () => {
      const target = document;
      const [orig, queries] = [readDomQuery(target, "getElementById"), [] as string[]];
      const restore = trackDom("probe", queries);
      try {
        assert.notEqual(readDomQuery(target, "getElementById"), orig);
        document.getElementById("missing");
        throw new Error("boom");
      } catch (err) {
        assert.match((err as Error).message, /boom/);
      } finally {
        restore();
      }
      assert.equal(readDomQuery(target, "getElementById"), orig);
      assert.deepEqual(queries, ["probe:getElementById(missing)"]);
      await Promise.resolve();
    }));
});
