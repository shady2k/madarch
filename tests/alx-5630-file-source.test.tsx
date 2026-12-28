import assert from "node:assert/strict";
import { afterEach, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import CodeFrameComponent from "../plugins/ui/code-frame/src/browser.tsx";
import {
  highlightCodeLines,
  MAX_HIGHLIGHT_LINE_LENGTH,
  MAX_HIGHLIGHT_LINES,
} from "../plugins/ui/code-frame/src/highlight.ts";
import SyntaxTokenComponent from "../plugins/ui/syntax-token/src/browser.tsx";
import FileSourceComponent from "../plugins/entity/file/src/source.tsx";
import {
  createLoadingState,
  isMidLineContinuation,
  languageFromPath,
  MAX_RENDERED_CHARS,
  MAX_RENDERED_LINES,
  mergeGraphTextPage,
  parseGraphTextRequest,
} from "../plugins/entity/file/src/text-state.ts";

if (typeof document === "undefined") GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const activeRoots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => {
  while (activeRoots.length) {
    const r = activeRoots.pop();
    await act(async () => {
      r?.unmount();
      await Promise.resolve();
    });
  }
  document.body.innerHTML = "";
});

type StubProps = Readonly<Record<string, unknown>> & { readonly children?: ReactNode };
type StubFn = (p: StubProps) => ReactElement;

function registerStubs(registry: Map<string, StubFn>, ctx: UiComponentContext): void {
  registry.set("ui.syntax-token", (p) => createElement(SyntaxTokenComponent, { context: ctx, props: p }));
  registry.set("ui.code-frame", (p) => createElement(CodeFrameComponent, { context: ctx, props: p }));
  registry.set("ui.stack", (p) =>
    createElement("div", { "data-ui": "stack", "data-source-state": p["data-source-state"] }, p.children),
  );
  registry.set("ui.text", (p) => createElement("span", { "data-ui": "text" }, p.children));
  registry.set("ui.skeleton", () => createElement("div", { "data-ui": "skeleton" }));
  registry.set("ui.alert", (p) => createElement("div", { "data-ui": "alert", "data-variant": p.variant }, p.children));
  registry.set("ui.button", (p) =>
    createElement(
      "button",
      {
        type: "button",
        disabled: Boolean(p.disabled),
        onClick: p.onClick as (() => void) | undefined,
        "data-copy": typeof p.copyValue === "string" ? p.copyValue : undefined,
      },
      p.children,
    ),
  );
}

function makeContext(cardId: string, invoke: UiComponentContext["invoke"]): UiComponentContext {
  const operations: UiComponentContext["operations"] = [
    { name: "graph.text", owner: "graph", description: "Read text" },
    { name: "file.get", owner: "file", entityKind: "code.file", description: "Get file" },
  ];
  const registry = new Map<string, StubFn>();
  const ctx: UiComponentContext = {
    instanceId: "file-source-test",
    componentId: "entity.file.source",
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    signal: new AbortController().signal,
    operations,
    invoke,
    objectCard: {
      entityKind: "code.file",
      id: cardId,
      revision: 1,
      availableOperations: operations.map((o) => o.name),
      reload: () => undefined,
    },
    hasReactComponent: (id) => registry.has(id),
    component: ((id: string) => {
      const comp = registry.get(id);
      if (!comp) throw new Error(`Missing component: ${id}`);
      return comp;
    }) as UiComponentContext["component"],
  };
  registerStubs(registry, ctx);
  return ctx;
}

const hasTok = (parts: readonly { kind: string; text: string }[] | null | undefined, kind: string, text: string) =>
  Boolean(parts?.some((p) => p.kind === kind && p.text === text));

test("highlightCodeLines tokenizes typescript, json, sql and caps large inputs", () => {
  const ts = highlightCodeLines(
    ["// comment", 'export const x = "hi"; /* start', "end */ const n = 42;"],
    "typescript",
  );
  assert.equal(ts[0]?.[0]?.kind, "comment");
  assert.ok(hasTok(ts[1], "keyword", "export"));
  assert.ok(hasTok(ts[1], "string", '"hi"'));
  assert.ok(hasTok(ts[1], "comment", "/* start"));
  assert.equal(ts[2]?.[0]?.kind, "comment");
  assert.ok(hasTok(ts[2], "number", "42"));

  const json = highlightCodeLines(['{"key": "val", "n": 12, "ok": true}'], "json");
  assert.ok(hasTok(json[0], "keyword", '"key"'));
  assert.ok(hasTok(json[0], "string", '"val"'));
  assert.ok(hasTok(json[0], "number", "12"));
  assert.ok(hasTok(json[0], "keyword", "true"));

  const sql = highlightCodeLines(["SELECT 1 FROM users -- tail"], "sql");
  assert.ok(hasTok(sql[0], "keyword", "SELECT"));
  assert.ok(hasTok(sql[0], "comment", "-- tail"));
});

test("highlightCodeLines caps line count and line length", () => {
  const tooMany = Array.from({ length: MAX_HIGHLIGHT_LINES + 2 }, () => "const a = 1;");
  const cappedLines = highlightCodeLines(tooMany, "ts");
  assert.ok(cappedLines[MAX_HIGHLIGHT_LINES - 1] !== null);
  assert.equal(cappedLines[MAX_HIGHLIGHT_LINES], null);

  const tooLong = highlightCodeLines(["a".repeat(MAX_HIGHLIGHT_LINE_LENGTH + 1)], "ts");
  assert.equal(tooLong[0], null);
});

test("mergeGraphTextPage handles mid-line UTF-16 continuations without loss or duplication", () => {
  assert.equal(languageFromPath("tests/ui-typography.fixtures.ts"), "typescript");
  assert.deepEqual(parseGraphTextRequest("f1"), { id: "f1", lineStart: 1, lineEnd: 100 });
  assert.deepEqual(parseGraphTextRequest("f1", { lineStart: 1, columnStart: 262144 }), {
    id: "f1",
    lineStart: 1,
    lineEnd: 100,
    columnStart: 262144,
  });

  const first = mergeGraphTextPage(
    createLoadingState("f1"),
    {
      status: "found",
      lineStart: 1,
      lineEnd: 1,
      totalLines: 2,
      text: "prefix-",
      truncated: true,
      continuation: { lineStart: 1, columnStart: 8 },
      evidence: { path: "src/long.ts" },
    },
    undefined,
  );
  assert.equal(isMidLineContinuation(first.continuation), true);
  const second = mergeGraphTextPage(
    first,
    { status: "found", lineStart: 1, lineEnd: 2, totalLines: 2, text: "middle-😀\nnext", truncated: false },
    { lineStart: 1, columnStart: 8 },
  );
  assert.deepEqual(second.lines, [
    { number: 1, text: "prefix-middle-😀" },
    { number: 2, text: "next" },
  ]);
});

test("mergeGraphTextPage handles normal pages, empty, and capped states", () => {
  const p1 = {
    status: "found" as const,
    lineStart: 1,
    lineEnd: 2,
    totalLines: 4,
    text: "l1\nl2",
    truncated: true,
    continuation: { lineStart: 3 },
  };
  const p2 = { status: "found" as const, lineStart: 3, lineEnd: 4, totalLines: 4, text: "l3\nl4", truncated: false };
  const paged = mergeGraphTextPage(mergeGraphTextPage(createLoadingState("f2"), p1, undefined), p2, { lineStart: 3 });
  assert.deepEqual(
    paged.lines.map((l) => l.number),
    [1, 2, 3, 4],
  );
  assert.equal(mergeGraphTextPage(createLoadingState("f3"), { status: "unknown" }, undefined).status, "empty");
  const manyLines = Array.from({ length: MAX_RENDERED_LINES }, (_, i) => `line ${String(i + 1)}`).join("\n");
  const cap = {
    status: "found" as const,
    lineStart: 1,
    lineEnd: MAX_RENDERED_LINES,
    totalLines: 2000,
    text: manyLines,
    truncated: true,
    continuation: { lineStart: 1001 },
  };
  assert.equal(mergeGraphTextPage(createLoadingState("f4"), cap, undefined).capped, true);
  assert.ok(MAX_RENDERED_CHARS > 0);
});

async function renderCtx(root: ReturnType<typeof createRoot>, ctx: UiComponentContext): Promise<void> {
  await act(async () => {
    root.render(createElement(FileSourceComponent, { context: ctx }));
    await Promise.resolve();
  });
}

function deferredContext(cardId: string, path: string) {
  let resolve!: (value: unknown) => void;
  const ctx = makeContext(cardId, (name) =>
    name === "file.get"
      ? Promise.resolve({ entity: { path, language: "typescript" } })
      : new Promise((res) => {
          resolve = res;
        }),
  );
  return {
    ctx,
    resolve: (v: unknown) => {
      resolve(v);
    },
  };
}

test("FileSourceComponent drops stale responses when switching files", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  activeRoots.push(root);
  const a = deferredContext("file-a", "tests/a.ts");
  const b = deferredContext("file-b", "tests/b.ts");
  await renderCtx(root, a.ctx);
  assert.ok(container.querySelector('[data-source-state="loading"]'));
  await renderCtx(root, b.ctx);
  await act(async () => {
    a.resolve({
      status: "found",
      lineStart: 1,
      lineEnd: 1,
      totalLines: 1,
      text: "const STALE = true;",
      truncated: false,
    });
    await Promise.resolve();
  });
  assert.equal(container.textContent.includes("STALE"), false);
  await act(async () => {
    b.resolve({
      status: "found",
      lineStart: 1,
      lineEnd: 2,
      totalLines: 3,
      text: 'export const ok = "yes";\nconst n = 1;',
      truncated: true,
      continuation: { lineStart: 3 },
    });
    await Promise.resolve();
  });
  assert.ok(container.querySelector('[data-source-state="ready"]'));
  assert.ok(
    container.querySelector(".tok-keyword") &&
      container.querySelector(".tok-string") &&
      container.querySelector(".ui-code-frame-number"),
  );
});

test("FileSourceComponent renders empty and error states", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  activeRoots.push(root);

  await renderCtx(
    root,
    makeContext("file-empty", (name) =>
      name === "file.get"
        ? Promise.resolve({ entity: { path: "src/empty.ts" } })
        : Promise.resolve({ status: "unknown" }),
    ),
  );
  assert.ok(container.querySelector('[data-source-state="empty"]'));

  await renderCtx(
    root,
    makeContext("file-err", (name) =>
      name === "file.get" ? Promise.resolve({ entity: { path: "src/err.ts" } }) : Promise.reject(new Error("boom")),
    ),
  );
  assert.ok(container.querySelector('[data-source-state="error"]'));
});
