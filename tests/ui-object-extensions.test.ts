import { expect, test } from "bun:test";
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
