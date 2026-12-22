import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import React, { act, useEffect } from "react";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import type { BootHandle } from "../plugins/interface/web/src/browser.ts";
import type { BrowserContribution } from "../plugins/interface/web/src/browser-contribution.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ROOT = path.resolve(import.meta.dirname, "..");
const SVG_CTORS = ["SVGElement", "SVGGraphicsElement", "SVGTextContentElement", "SVGTextElement"] as const;
const NATIVE_GLOBALS =
  "fetch,Request,Response,Headers,Blob,File,AbortController,AbortSignal,ReadableStream,WritableStream,TransformStream".split(
    ",",
  ) as (keyof typeof globalThis)[];
const DOM_METHODS =
  "querySelector,querySelectorAll,getElementById,getElementsByClassName,getElementsByTagName,getElementsByName".split(
    ",",
  );
type WebBootFn = (c: readonly BrowserContribution[], r?: string | null, d?: string) => BootHandle | undefined;
type CompRender = Extract<BrowserContribution, { slot: "component" }>["render"];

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
    Object.assign(proto, { getBBox: () => ({ x: 0, y: 0, width: 32, height: 24 }), getComputedTextLength: () => 32 });
  }
  return () => {
    for (const [obj, key, desc] of saved) restoreProp(obj, key, desc);
  };
}

function trackDocQueries(queries: string[]): () => void {
  const target = document as unknown as Record<string, unknown>;
  const saved = DOM_METHODS.map((m) => [m, Object.getOwnPropertyDescriptor(target, m), target[m]] as const);
  for (const [m, , orig] of saved) {
    if (typeof orig !== "function") continue;
    target[m] = function (this: unknown, ...args: unknown[]) {
      if (this === document) queries.push(`${m}(${typeof args[0] === "string" ? args[0] : ""})`);
      return (orig as (...a: unknown[]) => unknown).apply(this, args);
    };
  }
  return () => {
    for (const [m, desc] of saved) restoreProp(target, m, desc);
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

async function waitForOrThrow(check: () => boolean, timeoutMs: number, label: string, html: () => string) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(`Timed out waiting for ${label} after ${String(timeoutMs)}ms; html=${html()}`);
}

async function checkMarkdown(): Promise<void> {
  const queries: string[] = [];
  const restore = trackDocQueries(queries);
  const mod = (await import(path.join(ROOT, "plugins/renderer/markdown/src/browser.ts"))) as Record<string, unknown>;
  const render = mod.default as (f: string, s: string, cb: () => HTMLElement) => Element;
  const node = render("markdown", "# Title", () => document.createElement("div"));
  try {
    assert.equal(node.querySelector("h1")?.textContent, "Title", "markdown must render <h1>Title</h1>");
    assert.deepEqual(queries, [], "markdown renderer must not query global document");
  } finally {
    restore();
    node.remove();
  }
}

function assertSanitizedSvg(sanitizeDiagram: (svg: string) => DocumentFragment): void {
  const safe = sanitizeDiagram(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><rect width="120" height="60"/></svg>',
  );
  assert.equal(safe.querySelector("svg")?.getAttribute("width"), "120");
  assert.equal(safe.querySelector("svg")?.getAttribute("height"), "60");
}

async function checkMermaid(): Promise<void> {
  const mod = (await import(path.join(ROOT, "plugins/renderer/mermaid/src/browser.ts"))) as {
    default: (f: string, s: string, cb: () => HTMLElement) => Element;
    sanitizeDiagram: (svg: string) => DocumentFragment;
  };
  // Happy DOM 20.14.5 truncates <svg><style>...</style></svg>, so flowchart completion here is NOT SVG proof;
  // real Chromium flowchart <svg> rendering is verified by tests/diagram-frame-browser.test.ts.
  const flow = mod.default("mermaid", "graph LR\nA-->B", () => document.createElement("div"));
  const seq = mod.default("mermaid", "sequenceDiagram\nA->>B: hi", () => document.createElement("div"));
  try {
    await waitForOrThrow(
      () => flow.querySelector("details > summary")?.textContent === "Diagram source",
      3000,
      "mermaid flowchart completion (non-SVG source panel)",
      () => flow.innerHTML,
    );
    assert.equal(flow.querySelector("p")?.textContent, undefined, `mermaid flowchart failed: ${flow.innerHTML}`);
    await waitForOrThrow(
      () => seq.querySelectorAll("g").length > 0 && seq.querySelector("details > summary") !== null,
      3000,
      "mermaid sequence diagram nodes",
      () => seq.innerHTML,
    );
    assert.equal(seq.querySelector("p")?.textContent, undefined, `mermaid sequence failed: ${seq.innerHTML}`);
    assertSanitizedSvg(mod.sanitizeDiagram);
  } finally {
    flow.remove();
    seq.remove();
  }
}

function makeRootContribution(label: string, version: string, onCleanup?: () => void): BrowserContribution {
  const Child = () => {
    useEffect(() => onCleanup, []);
    return React.createElement("main", { "data-testid": "iso-web-root" }, label);
  };
  return {
    slot: "component",
    version,
    componentId: "ui.shell",
    framework: "react",
    url: `stub://shell-${version}`,
    render: (() => React.createElement(Child)) as unknown as CompRender,
  };
}

async function verifyWorkingWebRoot(boot: WebBootFn, app: HTMLDivElement, queries: string[]): Promise<void> {
  let cleanedV1 = false;
  const v1 = makeRootContribution("root-v1", "1.0.0", () => {
    cleanedV1 = true;
  });
  let handle: BootHandle | undefined;
  await act(async () => {
    handle = boot([v1], "ui.shell");
    await Promise.resolve();
  });
  assert.ok(handle, "working web boot must return BootHandle");
  assert.equal(app.querySelector('[data-testid="iso-web-root"]')?.textContent, "root-v1");
  assert.equal(app.querySelector(".ui-unavailable"), null);
  assert.ok(queries.includes("querySelector(#app)"), "web host role must mount #app");
  await act(async () => {
    handle?.applyUpdate([makeRootContribution("root-v2", "1.0.1")]);
    await Promise.resolve();
  });
  assert.equal(app.querySelector('[data-testid="iso-web-root"]')?.textContent, "root-v2");
  assert.equal(cleanedV1, true, "replacing root component via applyUpdate must clean up previous root");
}

async function checkWebBoot(): Promise<void> {
  const priorApps = [...document.querySelectorAll("#app")].map((n) => [n, n.parentNode, n.nextSibling] as const);
  for (const [n] of priorApps) n.remove();
  const queries: string[] = [];
  const restoreDoc = trackDocQueries(queries);
  const origFetch = globalThis.fetch;
  const ok = () => new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  globalThis.fetch = (() => Promise.resolve(ok())) as unknown as typeof fetch;
  // A shared happy-dom document in this worker may still contain another test file's #app root.
  for (const stale of document.querySelectorAll("#app")) stale.remove();
  const diagApp = document.body.appendChild(Object.assign(document.createElement("div"), { id: "app" }));
  let liveApp: HTMLDivElement | undefined;
  try {
    const web = (await import(path.join(ROOT, "plugins/interface/web/src/browser.ts"))) as { boot: WebBootFn };
    assert.equal(web.boot([], null, "iso-diag"), undefined);
    const unavailable = diagApp.querySelector(".ui-unavailable");
    assert.equal(unavailable?.getAttribute("data-diagnostic"), "iso-diag");
    assert.ok(unavailable.querySelector('[role="alert"]'), "diagnostic branch must render alert");
    diagApp.remove();
    liveApp = document.body.appendChild(Object.assign(document.createElement("div"), { id: "app" }));
    await verifyWorkingWebRoot(web.boot, liveApp, queries);
    // BootHandle has no dispose()/unmount(): v1 replacement cleanup is proved above; final root teardown uses realm exit.
  } finally {
    globalThis.fetch = origFetch;
    restoreDoc();
    diagApp.remove();
    liveApp?.remove();
    for (const [n, parent, next] of priorApps.reverse()) parent?.insertBefore(n, next);
  }
}

void describe("isolated host and renderer browser entries", () => {
  void it("verifies markdown heading, mermaid sequence/sanitize (flowchart SVG is Chromium-tested)", () =>
    withDomEnv(async () => {
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on("unhandledRejection", onUnhandled);
      try {
        await checkMarkdown();
        await checkMermaid();
        assert.deepEqual(unhandled, []);
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    }));

  void it("verifies web diagnostic, root replacement cleanup (not final unmount), and i18n runtime", () =>
    withDomEnv(async () => {
      const [prevLang, prevRt] = [document.documentElement.lang, localization()];
      let stopI18n: (() => void) | undefined;
      try {
        await checkWebBoot();
        const i18n = (await import(path.join(ROOT, "plugins/platform/i18n/src/browser.ts"))) as {
          bootLocalization: (input: unknown) => Promise<() => void>;
        };
        stopI18n = await i18n.bootLocalization({});
        assert.match(document.documentElement.lang, /^[a-z]{2}(?:-[A-Z]{2})?$/);
        const rt = localization();
        assert.ok(rt, "i18n must install localization runtime");
        assert.equal(rt.translate("iso", { en: { hello: "Hello" }, ru: { hello: "Привет" } }, "hello"), "Hello");
      } finally {
        stopI18n?.();
        installLocalization(prevRt);
        document.documentElement.lang = prevLang;
      }
    }));
});
