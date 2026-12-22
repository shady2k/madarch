import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const ROOT = path.resolve(import.meta.dirname, "..");
const SVG_CTORS = ["SVGElement", "SVGGraphicsElement", "SVGTextContentElement", "SVGTextElement"] as const;
const NATIVE_GLOBALS =
  "fetch,Request,Response,Headers,Blob,File,AbortController,AbortSignal,ReadableStream,WritableStream,TransformStream".split(
    ",",
  ) as (keyof typeof globalThis)[];

function restoreProp(obj: Record<string, unknown>, key: string, desc: PropertyDescriptor | undefined): void {
  if (desc) Object.defineProperty(obj, key, desc);
  else Reflect.deleteProperty(obj, key);
}

function patchSvgProto(): () => void {
  const saved: Array<[Record<string, unknown>, string, PropertyDescriptor | undefined]> = [];
  for (const name of SVG_CTORS) {
    const proto = (globalThis as unknown as Record<string, { prototype?: Record<string, unknown> } | undefined>)[name]
      ?.prototype;
    if (!proto) continue;
    for (const k of ["getBBox", "getComputedTextLength"])
      saved.push([proto, k, Object.getOwnPropertyDescriptor(proto, k)]);
    proto.getBBox = () => ({ x: 0, y: 0, width: 32, height: 24 });
    proto.getComputedTextLength = () => 32;
  }
  return () => {
    for (const [obj, key, desc] of saved) restoreProp(obj, key, desc);
  };
}

async function withDomEnv<T>(fn: () => Promise<T>): Promise<T> {
  const own = typeof globalThis.document === "undefined";
  const saved = own ? NATIVE_GLOBALS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const) : [];
  if (own) {
    GlobalRegistrator.register();
    for (const [k, desc] of saved) if (desc) Object.defineProperty(globalThis, k, desc);
  }
  const restoreSvg = patchSvgProto();
  try {
    return await fn();
  } finally {
    restoreSvg();
    if (own) await GlobalRegistrator.unregister();
  }
}

async function waitMermaid(node: Element): Promise<void> {
  for (let i = 0; i < 100 && !node.querySelector("details, p"); i++) await new Promise((r) => setTimeout(r, 20));
}

async function checkRenderer(rel: string, format: string, source: string): Promise<void> {
  const mod = (await import(path.join(ROOT, rel, "src/browser.ts"))) as Record<string, unknown>;
  assert.equal(typeof mod.default, "function", `${rel} must export default renderer`);
  const render = mod.default as (f: string, s: string, cb: () => HTMLElement) => Element;
  const node = render(format, source, () => document.createElement("div"));
  try {
    assert.ok(node instanceof Element, `${rel} must return an Element`);
    if (rel === "plugins/renderer/mermaid") await waitMermaid(node);
  } finally {
    node.remove();
  }
}

void describe("isolated host and renderer browser entries", () => {
  void it("mounts markdown and mermaid renderers cleanly without unhandled rejections", () =>
    withDomEnv(async () => {
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on("unhandledRejection", onUnhandled);
      try {
        await checkRenderer("plugins/renderer/markdown", "markdown", "# Title");
        await checkRenderer("plugins/renderer/mermaid", "mermaid", "graph LR\nA-->B");
        assert.deepEqual(unhandled, []);
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    }));

  void it("boots web host diagnostic entry and i18n localization entry cleanly", () =>
    withDomEnv(async () => {
      const app = document.body.appendChild(Object.assign(document.createElement("div"), { id: "app" }));
      const prevLang = document.documentElement.lang;
      try {
        const web = (await import(path.join(ROOT, "plugins/interface/web/src/browser.ts"))) as Record<string, unknown>;
        assert.equal(typeof web.boot, "function");
        (web.boot as (c: readonly unknown[], r: string | null, d: string) => unknown)([], null, "iso-diag");
        assert.ok(app.childNodes.length > 0, "web boot must render diagnostic container");
        const i18n = (await import(path.join(ROOT, "plugins/platform/i18n/src/browser.ts"))) as Record<string, unknown>;
        assert.equal(typeof i18n.bootLocalization, "function");
        await (i18n.bootLocalization as (input: unknown) => Promise<void>)({});
        assert.ok(document.documentElement.lang.length > 0, "i18n must set document lang");
      } finally {
        document.documentElement.lang = prevLang;
        app.remove();
      }
    }));
});
