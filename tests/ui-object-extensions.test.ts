import { expect, test } from "bun:test";
import { uiAssets } from "../plugins/interface/web/src/ui-assets.ts";
import { activeCardTab, cardExtensions } from "../plugins/view/object-page/src/object-extensions.tsx";
import { loadSlots, type BrowserContribution } from "../plugins/interface/web/src/slots.ts";

const tab = {
  slot: "object-extension",
  version: "1.0.0",
  extensionId: "view.example:notes",
  extension: {
    kind: "tab",
    entityKind: "example.record",
    label: "Notes",
    requiresAll: ["notes.list"],
    node: { componentId: "view.example.notes", instanceId: "notes" },
  },
} as const;
const page: BrowserContribution = {
  slot: "page",
  version: "1.0.0",
  url: "/notes.js",
  pageId: "notes",
  page: { id: "notes", route: { prefix: "notes" }, nodes: [] },
};
const invoke = () => Promise.resolve(undefined);
const signal = new AbortController().signal;

test("slot removal makes stale links unavailable and updates subscribers once", async () => {
  const slots = loadSlots([page]);
  expect((await slots.resolveRouteEntry(["notes"], [], invoke, signal))?.pageId).toBe("notes");
  let notifications = 0;
  slots.subscribePages(() => notifications++);
  slots.update({ changed: [], removed: [{ slot: "page", id: "notes" }] });
  expect(await slots.resolveRouteEntry(["notes"], [], invoke, signal)).toBeUndefined();
  expect(await slots.resolveRouteEntry(["page", "notes"], [], invoke, signal)).toBeUndefined();
  expect(slots.navPages).toEqual([]);
  expect(notifications).toBe(1);
});

test("enabling, removing and reenabling an object extension never duplicates it", () => {
  const slots = loadSlots([]);
  const snapshot = () => slots.envFor([], invoke, signal).objectExtensions;
  slots.update({ changed: [tab, tab], removed: [] });
  expect(snapshot()).toEqual([{ extensionId: tab.extensionId, extension: tab.extension }]);
  slots.update({ changed: [], removed: [{ slot: "object-extension", id: tab.extensionId }] });
  expect(snapshot()).toEqual([]);
  slots.update({ changed: [tab], removed: [] });
  expect(snapshot()).toHaveLength(1);
});

test("restricted pages require discovery permission even through a direct link", async () => {
  const slots = loadSlots([
    { ...page, page: { id: "notes", route: { prefix: "notes" }, nodes: [], requiresAll: ["notes.list"] } },
  ]);
  const allowed = [{ name: "notes.list", owner: "example", description: "Notes" }];
  expect(await slots.resolveRouteEntry(["page", "notes"], [], invoke, signal)).toBeUndefined();
  expect((await slots.resolveRouteEntry(["notes"], allowed, invoke, signal))?.pageId).toBe("notes");
});

test("invalid declarations are discarded and duplicate contributions cannot disagree across owners", () => {
  const invalid = { ...tab, extension: { ...tab.extension, order: 0.5 } };
  const slots = loadSlots([invalid]);
  expect(slots.envFor([], invoke, signal).objectExtensions).toEqual([]);
  const replacement = { ...tab, extension: { ...tab.extension, label: "Updated" } };
  const ui = uiAssets(() => [{ owner: "fixture", value: [tab, replacement] }], [], undefined, 0);
  const conflict = uiAssets(
    () => [
      { owner: "fixture", value: tab },
      { owner: "other", value: replacement },
    ],
    [],
    undefined,
    0,
  );
  try {
    expect(ui.list()).toEqual([replacement]);
    expect(conflict.list()).toEqual([]);
  } finally {
    ui.close();
    conflict.close();
  }
});

test("card extension kinds share ordering while explicit defaults outrank priority", () => {
  const extension = (kind: "action" | "block", order: number) => ({
    extensionId: `fixture:${kind}`,
    extension: { ...tab.extension, kind, order },
  });
  const tabs = [
    { extensionId: "fixture:low", extension: { ...tab.extension, defaultPriority: 1 } },
    { extensionId: "fixture:high", extension: { ...tab.extension, defaultPriority: 5 } },
  ];
  const ops = [{ name: "record.list", owner: "fixture", entityKind: "example.record", description: "Records" }];
  const context = {
    operations: ops,
    discoveryCurrent: true,
    hasReactComponent: () => true,
    objectExtensions: [extension("block", 2), ...tabs, extension("action", -1)],
  };
  const { entries } = cardExtensions(context, "record.list", ["notes.list"]);
  expect(entries.map((e) => e.extension.kind)).toEqual(["action", "tab", "tab", "block"]);
  expect(activeCardTab(tabs)).toBe("fixture:high");
  expect(activeCardTab(tabs, undefined, "fixture:low")).toBe("fixture:low");
  expect(activeCardTab(tabs, "fixture:high", "fixture:low")).toBe("fixture:high");
});
