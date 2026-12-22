import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import React, { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { UiComponentContext, UiComponentType } from "../packages/contracts/ui/src/index.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ROOT = path.resolve(import.meta.dirname, "..");
const DOM_METHODS =
  "querySelector,querySelectorAll,getElementById,getElementsByClassName,getElementsByTagName,getElementsByName".split(
    ",",
  );
const NATIVE_GLOBALS =
  "fetch,Request,Response,Headers,Blob,File,AbortController,AbortSignal,ReadableStream,WritableStream,TransformStream".split(
    ",",
  ) as (keyof typeof globalThis)[];
const NON_COMPONENT_BROWSER = new Set([
  "plugins/interface/web",
  "plugins/platform/i18n",
  "plugins/renderer/markdown",
  "plugins/renderer/mermaid",
]);

function discoverComponentPlugins(): { components: string[]; nonUi: number } {
  const root = path.join(ROOT, "plugins");
  const components: string[] = [];
  let nonUi = 0;
  for (const cat of fs.readdirSync(root).sort()) {
    const dir = path.join(root, cat);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const n of fs.readdirSync(dir).sort()) {
      const rel = `plugins/${cat}/${n}`;
      if (!fs.existsSync(path.join(dir, n, "package.json"))) continue;
      const hasBrowser = ["browser.tsx", "browser.ts"].some((f) => fs.existsSync(path.join(dir, n, "src", f)));
      if (!hasBrowser) nonUi++;
      else if (!NON_COMPONENT_BROWSER.has(rel)) components.push(rel);
    }
  }
  return { components, nonUi };
}

function restoreProp(obj: Record<string, unknown>, key: string, desc: PropertyDescriptor | undefined): void {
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

function trackDom(label: string, queries: string[]): () => void {
  const target = document as unknown as Record<string, unknown>;
  const saved = DOM_METHODS.map((m) => [m, Object.getOwnPropertyDescriptor(target, m), target[m]] as const);
  for (const [m, , orig] of saved) {
    if (typeof orig !== "function") continue;
    target[m] = function (this: unknown, ...args: unknown[]) {
      if (this === document) queries.push(`${label}:${m}(${typeof args[0] === "string" ? args[0] : ""})`);
      return (orig as (...a: unknown[]) => unknown).apply(this, args);
    };
  }
  return () => {
    for (const [m, desc] of saved) restoreProp(target, m, desc);
  };
}

const stubComponent =
  (id: string): UiComponentType =>
  (p) => {
    const title = typeof p.title === "string" ? React.createElement("span", null, p.title) : null;
    const slots = [p.breadcrumbs, p.badge, p.titleControl, p.actions, p.content, p.children] as ReactNode[];
    return React.createElement("div", { "data-stub-component": id }, title, ...slots) as unknown as string;
  };

function makeUiContext(componentId: string, signal: AbortSignal): UiComponentContext {
  const noop = (): undefined => undefined;
  const props = {
    title: "Title",
    name: "file-text",
    label: "Label",
    value: "",
    options: [],
    onChange: noop,
    items: [],
  };
  const renderComponent: UiComponentContext["renderComponent"] = (node) =>
    Promise.resolve(Object.assign(document.createElement("div"), { dataset: { stubNode: node.componentId } }));
  return {
    instanceId: `iso-${componentId}`,
    componentId,
    operations: [],
    invoke: () => Promise.resolve({ items: [], total: 0 }),
    signal,
    renderBlock: () => document.createElement("div"),
    renderComponent,
    component: <P>(id: string) => stubComponent(id) as unknown as UiComponentType<P>,
    route: [""],
    pages: [],
    props,
  };
}

async function mountComponent(rel: string, queries: string[]): Promise<void> {
  const entry = ["browser.tsx", "browser.ts"].map((f) => path.join(ROOT, rel, "src", f)).find((p) => fs.existsSync(p));
  assert.ok(entry, `${rel} missing browser entry`);
  const host = document.body.appendChild(document.createElement("div"));
  const [controller, root, restore] = [new AbortController(), createRoot(host), trackDom(rel, queries)];
  const context = makeUiContext(rel.replace(/^plugins\//, "").replace("/", "."), controller.signal);
  try {
    const mod = (await import(entry)) as Record<string, unknown>;
    assert.equal(typeof mod.default, "function", `${rel} must export default component`);
    const Comp = mod.default as React.FC<{ context: UiComponentContext; props: unknown }>;
    await act(async () => {
      root.render(React.createElement(Comp, { context, props: context.props }));
      await Promise.resolve();
    });
    assert.ok(host.isConnected, `${rel} host disconnected`);
  } finally {
    try {
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
    } finally {
      restore();
      controller.abort();
      host.remove();
    }
  }
}

void describe("isolated component browser boot for plugins/{ui,nav,view}/*", () => {
  void it("instruments load, mount, and unmount with zero document DOM queries", () =>
    withDomEnv(async () => {
      const { components, nonUi } = discoverComponentPlugins();
      assert.equal(components.length, 45);
      assert.ok(nonUi >= 60);
      const [queries, unhandled] = [[] as string[], [] as unknown[]];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on("unhandledRejection", onUnhandled);
      try {
        for (const rel of components) await mountComponent(rel, queries);
        assert.deepEqual(queries, [], `unexpected component DOM queries:\n${queries.join("\n")}`);
        assert.deepEqual(unhandled, [], "unhandled rejections during component mount");
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    }));

  void it("restores document query hooks even when cleanup throws", () =>
    withDomEnv(async () => {
      const target = document as unknown as Record<string, unknown>;
      const [orig, queries] = [target.getElementById, [] as string[]];
      const restore = trackDom("probe", queries);
      try {
        assert.notEqual(target.getElementById, orig);
        document.getElementById("missing");
        throw new Error("boom");
      } catch (err) {
        assert.match((err as Error).message, /boom/);
      } finally {
        restore();
      }
      assert.equal(target.getElementById, orig);
      assert.deepEqual(queries, ["probe:getElementById(missing)"]);
      await Promise.resolve();
    }));
});
