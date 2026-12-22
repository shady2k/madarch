import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { createDescriptorsLoader } from "../plugins/interface/web/src/operations-client.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import deploymentEn from "../plugins/entity/deployment/locales/en.json";
import deploymentRu from "../plugins/entity/deployment/locales/ru.json";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import Definitions from "../plugins/ui/definition-list/src/browser.tsx";
import Sheet from "../plugins/ui/sheet/src/browser.tsx";
import { RecordDetailSheet } from "../plugins/view/collection/src/detail-sheet.tsx";
import RelationsView from "../plugins/view/relations/src/browser.tsx";
import { resolveRelatedLinks } from "../plugins/view/relations/src/resolve-links.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const UI_MAP = {
  "ui.badge": Badge,
  "ui.button": Button,
  "ui.card": Card,
  "ui.definition-list": Definitions,
  "ui.sheet": Sheet,
  "view.relations": RelationsView,
};
const REGISTRY = createComponentLookup(
  new Map(Object.entries(UI_MAP).map(([k, r]) => [k, { render: r, framework: "react" as const }])),
);
const colMeta = (owner: string, label: string, columns: readonly string[]) => ({
  label,
  space: "Сущности",
  columns,
  detail: { operation: `${owner}.get`, inputField: "id", idField: "id", entityField: "entity" },
});
const TASK_COLLECTION = colMeta("task", "Задачи", ["title", "status"]);
const depLoc = { en: deploymentEn, ru: deploymentRu };
const [msCol, depCol] = [
  colMeta("milestone", "Вехи", ["name"]),
  { ...colMeta("deployment", "Развёртывания", ["status"]), locales: depLoc },
];
const OPS: UiComponentContext["operations"] = [
  { name: "task.list", owner: "task", description: "Задачи", collection: TASK_COLLECTION },
  { name: "milestone.list", owner: "milestone", description: "Вехи", collection: msCol },
  { name: "deployment.list", owner: "deployment", description: "Развёртывания", collection: depCol },
];
const makeCtx = (invoke: UiComponentContext["invoke"], signal = new AbortController().signal): UiComponentContext => ({
  instanceId: "test-rel",
  componentId: "view.relations",
  route: ["collection", "task.list"],
  signal,
  component: REGISTRY,
  operations: OPS,
  invoke,
  renderBlock: () => document.createElement("div"),
  renderComponent: () => Promise.resolve(document.createElement("div")),
});
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 10));
async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  await SharedReact.act(async () => {
    await Promise.resolve();
  });
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`waitFor timed out after ${String(timeoutMs)}ms`);
    await SharedReact.act(async () => {
      await tick();
    });
  }
}
const cleanDrawers = () => {
  for (const el of document.body.querySelectorAll(".sheet-drawer, [data-radix-portal]")) el.remove();
};
const mountToggleable = async (
  host: HTMLElement,
  render: () => ReturnType<typeof SharedReact.createElement>,
  ctx: UiComponentContext,
) => {
  let close!: () => void;
  const Wrapper = () => {
    const [open, setOpen] = SharedReact.useState(true);
    close = () => {
      setOpen(false);
    };
    return open ? render() : null;
  };
  await SharedReact.act(async () => {
    host.replaceChildren(mountReactComponent(Wrapper, ctx));
    await Promise.resolve();
  });
  return () =>
    SharedReact.act(async () => {
      close();
      await Promise.resolve();
    });
};
async function withLocale(lang: "en" | "ru", run: () => Promise<void> | void): Promise<void> {
  const [prevLang, prevRt, prevStored] = [
    document.documentElement.lang,
    localization(),
    localStorage.getItem("madarch.language"),
  ];
  localStorage.setItem("madarch.language", lang);
  try {
    await bootLocalization({});
    await run();
  } finally {
    installLocalization(prevRt);
    document.documentElement.lang = prevLang;
    if (prevStored === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", prevStored);
  }
}

void test("operations-client loader: shares in-flight, retries after error, forces on reload, and isolates instances", async () => {
  const originalFetch = globalThis.fetch;
  let [calls, shouldFail] = [0, true];
  let releaseFirst!: () => void;
  const gate = new Promise<void>((r) => {
    releaseFirst = r;
  });
  globalThis.fetch = (async () => {
    calls += 1;
    if (shouldFail) return new Response("fail", { status: 500 });
    if (calls === 2) await gate;
    return new Response(JSON.stringify([{ name: `op.${String(calls)}`, description: "d" }]), { status: 200 });
  }) as unknown as typeof fetch;
  try {
    const describeOps = createDescriptorsLoader();
    await assert.rejects(() => describeOps({ force: true }), /500/);
    shouldFail = false;
    const [p1, p2] = [describeOps(), describeOps()];
    releaseFirst();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.deepEqual([calls, r1, await describeOps()], [2, r2, r1]);
    assert.deepEqual([(await describeOps({ force: true }))[0]?.name, calls], ["op.3", 3]);
    const isolated = createDescriptorsLoader();
    assert.deepEqual([(await isolated())[0]?.name, calls], ["op.4", 4]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
void test("resolveRelatedLinks: 0 list calls on 10k collection, prefix-first 1 call, and abort stops work", async () => {
  const calls: string[] = [];
  const ctx = makeCtx((op, input) => {
    calls.push(op);
    if (op === "task.list") return Promise.resolve({ items: [], total: 10_000 });
    const id = (input as { id?: string }).id;
    return Promise.resolve(
      op === "milestone.get" && id === "milestone-abc" ? { entity: { id, name: "Release 1" } } : null,
    );
  });
  assert.equal((await resolveRelatedLinks(ctx, ["milestone-abc"])).get("milestone-abc")?.title, "Release 1");
  assert.deepEqual(calls, ["milestone.get"]);
  calls.length = 0;
  assert.equal((await resolveRelatedLinks(ctx, ["missing-0123456789abcdef"])).size, 0);
  assert.equal(calls.filter((n) => n.endsWith(".list")).length, 0);
  assert.ok(calls.length <= OPS.length);
  const [abortCalls, signals, controller] = [[] as string[], [] as AbortSignal[], new AbortController()];
  await resolveRelatedLinks(
    makeCtx((op, _input, sig) => {
      abortCalls.push(op);
      signals.push(sig);
      controller.abort();
      return Promise.resolve(null);
    }),
    ["unknown-id"],
    controller.signal,
  );
  assert.deepEqual([abortCalls.length, signals[0]?.aborted], [1, true]);
});
void test("view.relations: unavailable target hides bare 64-char ID and unmount aborts lookup", async () => {
  const [bareId, seenSignals] = ["a".repeat(64), [] as AbortSignal[]];
  await withLocale("ru", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    try {
      const ctx = makeCtx((_op, _input, sig) => {
        seenSignals.push(sig);
        return Promise.reject(new Error("unavailable"));
      });
      const unmount = await mountToggleable(
        root,
        () =>
          SharedReact.createElement(RelationsView, {
            context: ctx,
            props: { outgoingEdges: [{ id: "e1", relationType: "deployedTo", targetId: bareId }], incomingEdges: [] },
          }),
        ctx,
      );
      await waitFor(() => /Развёрнуто в.*Связанная запись недоступна/.test(root.textContent));
      assert.match(root.textContent, /Развёрнуто в.*Связанная запись недоступна/);
      assert.equal(root.textContent.includes(bareId), false);
      assert.equal(root.querySelector(`[data-target-id="${bareId}"]`)?.getAttribute("title"), bareId);
      await unmount();
      assert.equal(seenSignals.at(-1)?.aborted, true);
    } finally {
      root.remove();
    }
  });
});
void test("detail-sheet: empty tags [] is hidden while invalid JSON string falls back cleanly", async () => {
  await withLocale("ru", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    const target = { operation: "task.list", prefix: "task", metadata: TASK_COLLECTION };
    const ctx = makeCtx(() => Promise.resolve(null));
    const check = async (row: Record<string, unknown>) => {
      const unmount = await mountToggleable(
        root,
        () =>
          SharedReact.createElement(RecordDetailSheet, {
            context: ctx,
            target,
            selection: { row, column: "title", value: row.title },
            onClose: () => {},
          }),
        ctx,
      );
      await waitFor(() => Boolean(document.body.querySelector(".sheet-drawer")?.textContent));
      const txt = document.body.querySelector(".sheet-drawer")?.textContent ?? "";
      await unmount();
      cleanDrawers();
      return txt;
    };
    try {
      assert.equal((await check({ id: "t-1", title: "Empty tags", tags: "[]" })).includes("[]"), false);
      assert.match(await check({ id: "t-2", title: "Bad tags", tags: "[not-json" }), /\[not-json/);
    } finally {
      cleanDrawers();
      root.remove();
    }
  });
});
