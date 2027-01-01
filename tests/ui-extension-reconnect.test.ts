import type { UiContribution } from "../packages/contracts/ui/src/index.ts";
import { runInNewContext } from "node:vm";
import { expect, test } from "bun:test";
import { HOT_RELOAD_LINES } from "../plugins/interface/web/src/live-reload-script.ts";
import { loadSlots, type BrowserContribution } from "../plugins/interface/web/src/slots.ts";
import type { SlotUpdate } from "../plugins/interface/web/src/slot-update.ts";

type Source = { readonly slot: string; readonly componentId?: string; readonly pageId?: string };
type Load = (source: Source) => Promise<{ readonly ok: true; readonly item: Source; readonly source: Source }>;
type Handle = {
  applyUpdate(changed: readonly BrowserContribution[], removed?: SlotUpdate["removed"]): void;
  invalidateAccess(): void;
};
type Listener = (event: { readonly type: string; readonly data: string }) => void;

function harness(slots: ReturnType<typeof loadSlots>, initial: readonly BrowserContribution[]) {
  const listeners = new Map<string, Listener>();
  class Events {
    addEventListener(type: string, listener: Listener) {
      listeners.set(type, listener);
    }
  }
  const imports: (() => void)[] = [];
  const load: Load = (source) =>
    new Promise((resolve) => {
      imports.push(() => {
        resolve({ ok: true, item: { ...source, render: () => null } as Source, source });
      });
    });
  const attach = runInNewContext(`${HOT_RELOAD_LINES.join("\n")}\nattachLiveReload;`, {
    EventSource: Events,
    loadItem: load,
  }) as (handle: Handle, loaded: readonly BrowserContribution[]) => void;
  let invalidations = 0;
  attach(
    {
      applyUpdate: (changed, removed = []) => {
        slots.update({ changed, removed });
      },
      invalidateAccess: () => {
        invalidations++;
      },
    },
    initial,
  );
  const emit = (type: string, changed: readonly UiContribution[], removed: SlotUpdate["removed"] = []) => {
    listeners.get(type)?.({ type, data: JSON.stringify({ changed, removed }) });
  };
  return { imports, emit, invalidations: () => invalidations };
}

const page: BrowserContribution = {
  slot: "page",
  pageId: "standalone",
  version: "1.0.0",
  url: "/page.js",
  page: { id: "standalone", nodes: [] },
};
const declaration: BrowserContribution = {
  slot: "object-extension",
  extensionId: "fixture:tab",
  version: "1.0.0",
  extension: {
    kind: "tab",
    entityKind: "sample",
    label: "Tab",
    requiresAll: [],
    node: { componentId: "fixture.tab", instanceId: "tab" },
  },
};
const source: UiContribution = {
  slot: "component",
  componentId: "fixture.tab",
  version: "1.0.0",
  url: "/tab.js",
  framework: "react",
};
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test("generated live loader reconciles reconnect and cannot resurrect a removed pending import", async () => {
  const slots = loadSlots([page]);
  const { emit, imports, invalidations } = harness(slots, [page]);
  emit("ready", [page]);
  expect(invalidations()).toBe(0);
  emit("ui-update", [declaration, source]);
  expect(slots.components.has("fixture.tab")).toBe(false);
  emit(
    "ui-update",
    [],
    [
      { slot: "component", id: "fixture.tab" },
      { slot: "object-extension", id: "fixture:tab" },
    ],
  );
  imports.shift()?.();
  await settle();
  expect(slots.components.has("fixture.tab")).toBe(false);
  emit("ready", [declaration, source]);
  expect(invalidations()).toBe(1);
  expect(slots.pages.has("standalone")).toBe(false);
  const before = slots.pagesVersion();
  imports.shift()?.();
  await settle();
  expect(slots.components.has("fixture.tab")).toBe(true);
  expect(slots.pagesVersion()).toBe(before + 1);
});
