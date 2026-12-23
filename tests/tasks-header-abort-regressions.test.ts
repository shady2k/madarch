import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { UiComponentContext, UiModule } from "../packages/contracts/ui/src/index.ts";
import { hashHref } from "../packages/contracts/ui/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { createComponentLookup, UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { createThemeCssProvider } from "../plugins/interface/web/src/theme-assets.ts";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import { createThemeDefault } from "../plugins/ui/theme-default/src/index.ts";
import CollectionView from "../plugins/view/collection/src/browser.tsx";
import { BOTH_OPS, makeCtx, TASKS, withEnv } from "./collection-doop-fixture.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

const { createRoot } = __modules["react-dom/client"] as typeof import("react-dom/client");
const ALERT_LOOKUP = createComponentLookup(
  new Map([["ui.alert", { render: AlertPlugin, framework: "react" as const }]]),
);
const flush = async (turns = 6) => {
  for (let i = 0; i < turns; i += 1) {
    await new Promise<void>((resolve) => {
      queueMicrotask(resolve);
    });
  }
};
const abortError = () => new DOMException("signal is aborted without reason", "AbortError");

function withAlert(ctx: UiComponentContext): UiComponentContext {
  return {
    ...ctx,
    component: <P extends object = Readonly<Record<string, unknown>>>(id: string) =>
      id === "ui.alert" ? ALERT_LOOKUP<P>(id) : ctx.component<P>(id),
  };
}

function makeAbortingCtx(
  signal: AbortSignal,
  invoke: UiComponentContext["invoke"],
  rows: readonly Record<string, unknown>[] = TASKS,
): UiComponentContext {
  return withAlert({ ...makeCtx(BOTH_OPS, "task.list", rows), signal, invoke });
}

async function withMountedCollection(
  root: HTMLElement,
  run: (render: (ctx: UiComponentContext) => Promise<void>) => Promise<void>,
): Promise<void> {
  history.replaceState(null, "", hashHref("collection", "task.list"));
  const mounted = createRoot(root);
  const h = SharedReact.createElement;
  const render = (ctx: UiComponentContext) =>
    SharedReact.act(async () => {
      mounted.render(h(UiRuntimeContext.Provider, { value: ctx }, h(CollectionView, { context: ctx })));
      await flush();
    });
  try {
    await run(render);
  } finally {
    await SharedReact.act(() => {
      mounted.unmount();
    });
  }
}

void test("createThemeCssProvider compiles arbitrary [&...] variants such as [&_h1]:sr-only and [&_p]:!m-0", async () => {
  let themeMod: UiModule | undefined;
  void createThemeDefault().setup({
    provide: (_t: unknown, v: unknown) => {
      themeMod = Array.isArray(v) ? (v[0] as UiModule) : (v as UiModule);
    },
  } as never);
  assert.ok(themeMod);
  const files = ["plugins/view/collection/src/collection-header.tsx", "plugins/ui/alert/src/browser.tsx"];
  const provider = createThemeCssProvider(
    () => (themeMod ? [themeMod] : []),
    () =>
      Promise.resolve([
        ...files.map((file) => readFileSync(file, "utf8")),
        "[&_h1]:sr-only max-md:[&_h1]:!mb-0 [color:red] [invalid] [key]:",
      ]),
  );
  const css = await (await provider()).text();
  assert.match(css, /\.\\\[\\&_h1\\\]\\:sr-only\s+h1\s*\{[\s\S]*?position:\s*absolute/);
  assert.match(css, /\.\\\[\\&_p\\\]\\:\\!m-0\s+p\s*\{\s*margin:\s*0(?:px)?\s*!important/);
  assert.match(css, /\.max-md\\:\\\[\\&_h1\\\]\\:\\!mb-0\s+h1\s*\{\s*margin-bottom:\s*0(?:px)?\s*!important/);
  assert.match(css, /\.\\\[color\\:red\\\]\s*\{\s*color:\s*red/);
});

void test("useCollectionRows ignores AbortError on language/context switch and preserves board view", () =>
  withEnv(true, (root) =>
    withMountedCollection(root, async (render) => {
      const base = makeCtx(BOTH_OPS);
      await render(makeAbortingCtx(new AbortController().signal, base.invoke));
      assert.equal(root.querySelector('[role="alert"]')?.textContent ?? null, null);
      assert.equal(root.querySelectorAll("section h3").length, 2);

      const ctrl2 = new AbortController();
      const pending = Promise.withResolvers<unknown>();
      await render(
        makeAbortingCtx(ctrl2.signal, (op, input, signal) =>
          op === "task.list" ? pending.promise : base.invoke(op, input, signal),
        ),
      );
      await SharedReact.act(async () => {
        ctrl2.abort();
        pending.reject(abortError());
        await flush();
      });
      assert.equal(root.querySelector('[role="alert"]')?.textContent ?? null, null);
      assert.doesNotMatch(root.textContent, /signal is aborted without reason/);
      assert.equal(root.querySelectorAll("section h3").length, 2);

      const nextRows = TASKS.slice(0, 5);
      await render(
        makeAbortingCtx(new AbortController().signal, (op, input, signal) =>
          op === "task.list" ? Promise.resolve({ items: nextRows, total: 5 }) : base.invoke(op, input, signal),
        ),
      );
      assert.equal(root.querySelector('[role="alert"]')?.textContent ?? null, null);
      assert.equal(root.querySelector('[data-testid="collection-count"]')?.textContent, "5");
      assert.deepEqual(
        [...root.querySelectorAll("section h3")].map((heading) => heading.textContent),
        ["В работе · 5"],
      );
    }),
  ));

void test("useSchema abort while board is open keeps board columns and does not switch to list", () =>
  withEnv(true, (root) =>
    withMountedCollection(root, async (render) => {
      const base = makeCtx(BOTH_OPS);
      await render(makeAbortingCtx(new AbortController().signal, base.invoke));
      assert.equal(root.querySelectorAll("section h3").length, 2);

      const ctrl2 = new AbortController();
      const pendingSchema = Promise.withResolvers<unknown>();
      await render(
        makeAbortingCtx(ctrl2.signal, (op, input, signal) =>
          op === "task.schema" ? pendingSchema.promise : base.invoke(op, input, signal),
        ),
      );
      await SharedReact.act(async () => {
        ctrl2.abort();
        pendingSchema.reject(abortError());
        await flush();
      });
      assert.equal(root.querySelector('[role="alert"]')?.textContent ?? null, null);
      assert.equal(root.querySelectorAll("section h3").length, 2);
    }),
  ));

void test("useCollectionRows still surfaces non-abort load errors as localized ui.alert", () =>
  withEnv(true, (root) =>
    withMountedCollection(root, async (render) => {
      const base = makeCtx(BOTH_OPS);
      await render(
        makeAbortingCtx(new AbortController().signal, (op, input, signal) =>
          op === "task.list" ? Promise.reject(new Error("")) : base.invoke(op, input, signal),
        ),
      );
      const alert = root.querySelector('[role="alert"]');
      assert.ok(alert);
      assert.match(alert.textContent, /Не удалось загрузить коллекцию\./);
    }),
  ));
