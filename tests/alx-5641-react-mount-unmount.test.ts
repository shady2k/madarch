import "./dom.ts";
import { expect, test } from "bun:test";
import { createElement, useEffect } from "react";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { renderNode, type ComposeEnv } from "../plugins/interface/web/src/compose.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";

interface Deferred<T = void> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeContext(signal: AbortSignal): UiComponentContext {
  return {
    instanceId: "test-inst",
    componentId: "test.comp",
    operations: [],
    invoke: () => Promise.resolve(undefined),
    signal,
    subscribeEvent: () => () => undefined,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: () => () => null,
  };
}

function waitForMacrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

test("mountReactComponent unmounts root and runs effect cleanup on signal abort", async () => {
  const controller = new AbortController();
  const mounted = createDeferred();
  const cleanedUp = createDeferred();
  let mounts = 0;
  let cleanups = 0;

  const Comp = () => {
    useEffect(() => {
      mounts += 1;
      mounted.resolve();
      return () => {
        cleanups += 1;
        cleanedUp.resolve();
      };
    }, []);
    return createElement("span", null, "mounted");
  };

  const host = mountReactComponent(Comp, makeContext(controller.signal));
  document.body.appendChild(host);
  await mounted.promise;
  expect(mounts).toBe(1);
  expect(cleanups).toBe(0);
  expect(host.textContent).toBe("mounted");

  controller.abort();
  await cleanedUp.promise;
  expect(cleanups).toBe(1);
  expect(host.textContent).toBe("");
  host.remove();
});

test("mountReactComponent skips mounting when signal is already aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  let renders = 0;

  const Comp = () => {
    renders += 1;
    return createElement("span", null, "should-not-render");
  };

  const host = mountReactComponent(Comp, makeContext(controller.signal));
  await waitForMacrotask();
  expect(renders).toBe(0);
  expect(host.textContent).toBe("");
});

test("renderNode skips invoking component when signal aborts before mount", async () => {
  const controller = new AbortController();
  const invokeStarted = createDeferred();
  const invokeFinish = createDeferred<{ ok: boolean }>();
  let invokes = 0;
  let renders = 0;
  const components = new Map([
    [
      "test.async",
      {
        framework: "react" as const,
        render: () => {
          renders += 1;
          return createElement("span", null, "late");
        },
      },
    ],
  ]);
  const env: ComposeEnv = {
    components,
    operations: [{ name: "workspace.current", owner: "workspace", description: "ws" }],
    invoke: () => {
      invokes += 1;
      invokeStarted.resolve();
      return invokeFinish.promise;
    },
    signal: controller.signal,
    renderBlock: () => document.createElement("div"),
    component: () => () => null,
  };

  const renderPromise = renderNode(
    {
      componentId: "test.async",
      instanceId: "late-1",
      binding: { operation: "workspace.current", input: {} },
    },
    env,
    controller.signal,
  );
  await invokeStarted.promise;
  controller.abort();
  invokeFinish.resolve({ ok: true });
  const el = await renderPromise;
  await waitForMacrotask();
  expect(invokes).toBe(1);
  expect(renders).toBe(0);
  expect(el.textContent).toBe("");
});
