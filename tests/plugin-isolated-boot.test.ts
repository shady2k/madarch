import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { ReactNode } from "react";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import type { UiComponentContext, UiComponentType } from "../packages/contracts/ui/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
interface DomClientLike {
  readonly createRoot: (el: Element) => { render: (node: ReactNode) => void; unmount: () => void };
}
const SharedDomClient = __modules["react-dom/client"] as DomClientLike;
const ROOT = path.resolve(import.meta.dirname, "..");

function discoverPlugins(): string[] {
  const pluginsRoot = path.join(ROOT, "plugins");
  const out: string[] = [];
  for (const cat of fs.readdirSync(pluginsRoot).sort()) {
    const catDir = path.join(pluginsRoot, cat);
    if (!fs.statSync(catDir).isDirectory()) continue;
    for (const name of fs.readdirSync(catDir).sort()) {
      if (fs.existsSync(path.join(catDir, name, "package.json"))) out.push(`plugins/${cat}/${name}`);
    }
  }
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
function isPlugin(value: unknown): value is Plugin {
  if (!isObj(value) || !isObj(value.manifest) || typeof value.setup !== "function") return false;
  const m = value.manifest;
  return typeof m.id === "string" && Array.isArray(m.requires) && Array.isArray(m.provides);
}
function unwrapPlugin(value: unknown): Plugin | undefined {
  return isPlugin(value) ? value : isObj(value) && isPlugin(value.plugin) ? value.plugin : undefined;
}

function makeOptionsStub(tmpDir: string): Record<string, unknown> {
  const noop = (): undefined => undefined;
  const ok = () => Promise.resolve(true);
  const scope = { graphId: "iso", subject: "iso", revision: "1" };
  return {
    resolveScope: () => scope,
    resolvePermissions: () => ({}),
    onAccessChange: () => noop,
    connectionString: "postgres://127.0.0.1:1/isolated",
    connectionTimeoutMillis: 200,
    directory: tmpDir,
    pluginsRoot: path.join(ROOT, "plugins"),
    stateFile: path.join(tmpDir, "ws.json"),
    catalog: { list: () => [], resolve: () => undefined },
    available: new Set<string>(),
    profiles: [],
    consumers: [],
    writeLine: noop,
    host: { allow: ok, authorize: ok, run: () => Promise.resolve({}) },
    enqueue: () => Promise.resolve(),
    consume: () => noop,
    store: {},
  };
}

function instantiatePlugin(exportVal: unknown, tmpDir: string): Plugin | undefined {
  const direct = unwrapPlugin(exportVal);
  if (direct) return direct;
  if (typeof exportVal !== "function") return undefined;
  const fn = exportVal as (...args: unknown[]) => unknown;
  const order = fn.length > 0 ? [[makeOptionsStub(tmpDir)], [tmpDir], []] : [[], [makeOptionsStub(tmpDir)], [tmpDir]];
  for (const args of order) {
    try {
      const plugin = unwrapPlugin(fn(...args));
      if (plugin) return plugin;
    } catch {
      continue;
    }
  }
  return undefined;
}

function findPluginExport(mod: Record<string, unknown>, tmpDir: string): Plugin | undefined {
  for (const [key, val] of Object.entries(mod)) {
    if (!key.startsWith("create") && !isPlugin(val)) continue;
    const plugin = instantiatePlugin(val, tmpDir);
    if (plugin) return plugin;
  }
  return undefined;
}

async function runKernel(plugin: Plugin): Promise<{ ready: boolean; err?: unknown }> {
  const { id, requires, optional = [], provides } = plugin.manifest;
  const grants = { [id]: { read: [...requires, ...optional], provide: provides } };
  const kernel = createKernel({ plugins: [plugin], grants });
  try {
    await kernel.start();
    return { ready: kernel.health().ready };
  } catch (err) {
    return { ready: false, err };
  } finally {
    await kernel.stop();
  }
}

async function bootPluginIsolated(rel: string, tmpDir: string): Promise<string> {
  const entry = path.join(ROOT, rel, "src/index.ts");
  if (!fs.existsSync(entry)) return "no-index";
  const plugin = findPluginExport((await import(entry)) as Record<string, unknown>, tmpDir);
  if (!plugin) return "entry-only";
  const { ready, err } = await runKernel(plugin);
  const requires = plugin.manifest.requires.length;
  if (err !== undefined) {
    assert.ok(err instanceof Error, `${rel} rejected with non-Error`);
    assert.doesNotMatch(err.message, /Missing host grants/i, `${rel} failed on grants`);
    if (requires === 0) assert.match(err.message, /connect|ECONNREFUSED|ENOTFOUND|Postgres|pool|timeout/i, rel);
    return "fail-closed";
  }
  assert.equal(ready, requires === 0, `${rel} unexpected ready=${String(ready)} for requires=${String(requires)}`);
  return ready ? "started" : "pending-requires";
}

function stubComponent(componentId: string): UiComponentType {
  const h = SharedReact.createElement;
  return (p) => {
    const title = typeof p.title === "string" ? h("span", null, p.title) : null;
    const slots = [p.breadcrumbs, p.badge, p.titleControl, p.actions, p.content, p.children] as ReactNode[];
    return h("div", { "data-stub-component": componentId }, title, ...slots) as unknown as string;
  };
}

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
  const renderComponent: UiComponentContext["renderComponent"] = (node) => {
    const el = document.createElement("div");
    el.dataset.stubNode = node.componentId;
    return Promise.resolve(el);
  };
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

function trackDomQueries(rel: string, queries: string[]): () => void {
  const target = document as unknown as Record<string, unknown>;
  const origQs = target.querySelector as (this: Document, sel: string) => Element | null;
  const origQsa = target.querySelectorAll as (this: Document, sel: string) => NodeListOf<Element>;
  target.querySelector = (sel: string) => (queries.push(`${rel}:qs(${sel})`), origQs.call(document, sel));
  target.querySelectorAll = (sel: string) => (queries.push(`${rel}:qsa(${sel})`), origQsa.call(document, sel));
  return () => {
    target.querySelector = origQs;
    target.querySelectorAll = origQsa;
  };
}

async function mountUiPluginIsolated(rel: string, queries: string[]): Promise<void> {
  const tsx = path.join(ROOT, rel, "src/browser.tsx");
  const entry = fs.existsSync(tsx) ? tsx : path.join(ROOT, rel, "src/browser.ts");
  if (!fs.existsSync(entry) || rel.startsWith("plugins/renderer/")) return;
  const mod = (await import(entry)) as Record<string, unknown>;
  if (typeof mod.default !== "function") return;
  const host = document.createElement("div");
  document.body.append(host);
  const controller = new AbortController();
  const root = SharedDomClient.createRoot(host);
  const restore = trackDomQueries(rel, queries);
  const context = makeUiContext(rel.replace(/^plugins\//, "").replace("/", "."), controller.signal);
  try {
    await SharedReact.act(async () => {
      root.render(SharedReact.createElement(mod.default, { context, props: context.props }));
      await Promise.resolve();
    });
  } finally {
    await SharedReact.act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    restore();
    controller.abort();
    host.remove();
  }
}

void describe("isolated boot for all plugins/*/* packages", () => {
  void it("starts/stops or fails closed cleanly for every discovered plugin", async () => {
    const plugins = discoverPlugins();
    assert.ok(plugins.length >= 100, `expected all plugins, found ${String(plugins.length)}`);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-iso-boot-"));
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      for (const rel of plugins) assert.ok(await bootPluginIsolated(rel, tmpDir), rel);
      assert.deepEqual(unhandled, [], "unhandled rejections during isolated kernel boot");
    } finally {
      process.off("unhandledRejection", onUnhandled);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  void it("mounts every UI/view/nav browser plugin with contract-only stubs and no foreign DOM queries", async () => {
    const plugins = discoverPlugins().filter((p) => /^plugins\/(?:ui|view|nav|renderer|interface)\//.test(p));
    const unhandled: unknown[] = [];
    const queries: string[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      for (const rel of plugins) await mountUiPluginIsolated(rel, queries);
      assert.deepEqual(queries, [], `unexpected document DOM queries during mount:\n${queries.join("\n")}`);
      assert.deepEqual(unhandled, [], "unhandled rejections during isolated UI mount");
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
