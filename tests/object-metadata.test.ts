import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "bun:test";
import type { UiModule } from "../packages/contracts/ui/src/index.ts";
import { loadSlots, type BrowserContribution } from "../plugins/interface/web/src/slots.ts";
import { compileSpec } from "../packages/operation-spec/src/index.ts";
import { buildPrebuiltUiAssets } from "../plugins/interface/web/src/build-prebuilt.ts";
import { uiAssets } from "../plugins/interface/web/src/ui-assets.ts";
import { translateOperations } from "../plugins/interface/web/src/translate-operations.ts";
import { emptySchema } from "../plugins/platform/workspace/src/workspace.operation-schemas.ts";

const compile = () => () => {};
const owner = { owner: "selection-plugin", prefix: "selection" };
const spec = {
  name: "selection.fetch",
  description: "Fetch rows",
  permission: "selection.read",
  inputSchema: emptySchema,
  handler: () => Promise.resolve([]),
  entityKind: "selection.collection",
  collection: {
    space: "Selection",
    label: "Rows",
    columns: [],
    locales: { en: { label: "Rows", space: "Selection" } },
  },
} as const;

type RendererFixture = { format: string | null; version: string | number } | string;
const componentContribution = (
  componentId: string,
  renders?: RendererFixture,
  render = () => null,
): BrowserContribution =>
  ({
    slot: "component",
    componentId,
    version: "1",
    url: "/fixture",
    framework: "react",
    ...(renders === undefined ? {} : { renders }),
    render,
  }) as BrowserContribution;

test("object role survives descriptor serialization and localization", () => {
  const { descriptor } = compileSpec(owner, { ...spec, objectRole: "rows" }, compile);
  expect(JSON.stringify(descriptor)).toContain('"objectRole":"rows"');
  expect(translateOperations([descriptor])[0]?.objectRole).toBe("rows");
  expect(compileSpec(owner, spec, compile).descriptor).not.toHaveProperty("objectRole");
});

test("roles require valid explicit mode and scope while keeping defaults when omitted", () => {
  const asSpec = (extra: {
    objectRole?: "blocks";
    mode?: string;
    scope?: Parameters<typeof compileSpec>[1]["scope"] | null;
  }) => ({ ...spec, ...extra }) as Parameters<typeof compileSpec>[1];
  expect(() => compileSpec(owner, { ...spec, objectRole: "rows", mode: "write" }, compile)).toThrow(
    "Invalid object role",
  );
  expect(() => compileSpec(owner, { ...spec, objectRole: "save-view" }, compile)).toThrow("Invalid object role");
  expect(() => compileSpec(owner, { ...spec, objectRole: "blocks", scope: "app" }, compile)).toThrow(
    "Invalid object role",
  );
  expect(() => compileSpec(owner, asSpec({ objectRole: "blocks", mode: "raed" }), compile)).toThrow(
    "Invalid operation mode",
  );
  expect(() => compileSpec(owner, asSpec({ objectRole: "blocks", scope: null }), compile)).toThrow(
    "Invalid operation scope",
  );
  const omitted = compileSpec(owner, { ...spec, objectRole: "blocks" }, compile);
  expect([omitted.mode, omitted.scope, omitted.descriptor.objectRole]).toEqual(["read", "workspace", "blocks"]);
  const plain = compileSpec(owner, asSpec({ mode: "raed", scope: null }), compile);
  expect([plain.mode, plain.scope]).toEqual(["read", "workspace"]);
  expect(compileSpec(owner, { ...spec, objectRole: "save-view", mode: "write" }, compile).descriptor.objectRole).toBe(
    "save-view",
  );
});

test("browser boundary drops malformed renders without breaking boot or updates", () => {
  const valid = componentContribution("valid", { format: "structured", version: "1" });
  const badNum = componentContribution("bad-num", { format: "structured", version: 1 });
  const badShape = componentContribution("bad-shape", "invalid");
  const slots = loadSlots([valid, badNum, badShape]);
  expect(slots.dataRenderer("structured", "1")).toBe("valid");
  expect(slots.components.get("bad-num")?.renders).toBeUndefined();
  expect(slots.components.get("bad-shape")?.renders).toBeUndefined();
  expect(() => {
    slots.update([componentContribution("bad-num", { format: null, version: "1" })]);
  }).not.toThrow();
  expect(slots.dataRenderer("structured", "1")).toBe("valid");
});

test("same renderer pair update refreshes component without bumping pagesVersion; pair change bumps", () => {
  const firstRender = () => null;
  const nextRender = () => null;
  const slots = loadSlots([
    componentContribution("a", { format: "structured", version: "1" }, firstRender),
    componentContribution("c", { format: "structured", version: "2" }),
  ]);
  let pageBumps = 0;
  slots.subscribePages(() => (pageBumps += 1));
  const initialVersion = slots.pagesVersion();

  slots.update([componentContribution("a", { format: "structured", version: "1" }, nextRender)]);
  expect(slots.components.get("a")?.render).toBe(nextRender);
  expect(slots.pagesVersion()).toBe(initialVersion);
  expect(pageBumps).toBe(0);

  slots.update([componentContribution("a", { format: "structured", version: "2" }, nextRender)]);
  expect(slots.pagesVersion()).toBe(initialVersion + 1);
  expect(pageBumps).toBe(1);
  expect(slots.dataRenderer("structured", "2")).toBeUndefined();

  slots.update([componentContribution("a", { format: "structured", version: "3" }, nextRender)]);
  expect(slots.pagesVersion()).toBe(initialVersion + 2);
  expect(slots.dataRenderer("structured", "2")).toBe("c");
  expect(slots.dataRenderer("structured", "3")).toBe("a");
});

test("structured renderer conflicts disable only that version until the duplicate is removed", () => {
  const [a, b, v2] = [
    componentContribution("a", { format: "structured", version: "1" }),
    componentContribution("b", { format: "structured", version: "1" }),
    componentContribution("c", { format: "structured", version: "2" }),
  ];
  const slots = loadSlots([a, b, v2]);
  expect(slots.dataRenderer("structured", "1")).toBeUndefined();
  expect(slots.dataRenderer("structured", "2")).toBe("c");
  slots.update([], [{ slot: "component", id: "b" }]);
  expect(slots.dataRenderer("structured", "1")).toBe("a");
  slots.update([b]);
  expect(slots.dataRenderer("structured", "1")).toBeUndefined();
});

test("asset delivery preserves framework, filters invalid renders, and detects in-place renders mutation over SSE", async () => {
  const entry = new URL("../plugins/interface/web/src/renderer-metadata.ts", import.meta.url).pathname;
  const component = { slot: "component", version: "1.0.0", entry } as const;
  const mutableRenders = { format: "structured", version: "1" };
  const reusable = { ...component, componentId: "valid", framework: "react" as const, renders: mutableRenders };
  const modules = [
    { ...component, componentId: "dom", framework: "dom", renders: { format: "structured", version: "1" } },
    { ...component, componentId: "malformed", framework: "react", renders: { format: "structured", version: 1 } },
    reusable,
  ] as UiModule[];
  const assets = uiAssets(() => modules);
  const initial = assets.list();
  expect(initial.find((item) => item.componentId === "dom")).toMatchObject({ framework: "dom" });
  expect(initial.find((item) => item.componentId === "dom")).not.toHaveProperty("renders");
  expect(initial.find((item) => item.componentId === "malformed")).toMatchObject({ framework: "react" });
  expect(initial.find((item) => item.componentId === "malformed")).not.toHaveProperty("renders");
  const before = initial.find((item) => item.componentId === "valid");
  expect(before).toMatchObject({ framework: "react", renders: { format: "structured", version: "1" } });

  const events: Parameters<Parameters<ReturnType<typeof uiAssets>["subscribe"]>[0]>[0][] = [];
  const unsubscribe = assets.subscribe((event) => events.push(event));
  try {
    await assets.check();
    expect(events).toHaveLength(0);
    mutableRenders.version = "2";
    const event = await assets.check();
    expect(event?.changed.length).toBe(1);
    expect(events.length).toBe(1);
    const updated = (await assets.workspaceItems()).find((item) => item.componentId === "valid");
    expect(updated?.url).not.toBe(before?.url);
    expect(updated).toMatchObject({ framework: "react", renders: { format: "structured", version: "2" } });
    expect(events[0]?.changed[0]).toMatchObject({ url: updated?.url, renders: { format: "structured", version: "2" } });
  } finally {
    unsubscribe();
  }
});

async function buildPrebuiltRenderer(renders: { format: string; version: string }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-prebuilt-renders-"));
  const [shell, entry, id] = [path.join(dir, "shell.ts"), path.join(dir, "renderer.ts"), "ui.comp.renders"];
  const base = { slot: "component", version: "1.0.0", componentId: id, framework: "react", renders } as const;
  try {
    fs.writeFileSync(shell, "export const ok = true;\n");
    fs.writeFileSync(entry, 'export default () => "PREBUILT_RENDERER";\n');
    const prebuilt = await buildPrebuiltUiAssets([{ owner: id, value: { ...base, entry } }], { shellEntry: shell });
    const compiled = { owner: id, value: { ...base, entry: `/$bunfs/root/${path.basename(entry)}` } };
    return uiAssets(() => [compiled], [], prebuilt);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const assetText = async (assets: ReturnType<typeof uiAssets>, url: string) => (await assets.asset(url))?.text();

test("prebuilt component keeps serving bundled JS after in-place renders mutation without source file", async () => {
  const renders = { format: "structured", version: "1" };
  const assets = await buildPrebuiltRenderer(renders);
  const events: Parameters<Parameters<ReturnType<typeof uiAssets>["subscribe"]>[0]>[0][] = [];
  const unsubscribe = assets.subscribe((event) => events.push(event));
  try {
    const [before] = await assets.workspaceItems();
    const beforeUrl = String(before?.url);
    expect(before).toMatchObject({ framework: "react", renders: { format: "structured", version: "1" } });
    expect(await assetText(assets, beforeUrl)).toContain("PREBUILT_RENDERER");
    renders.version = "2";
    const event = await assets.check();
    const [updated] = await assets.workspaceItems();
    const nextUrl = String(updated?.url);
    expect([event?.changed.length, events.length]).toEqual([1, 1]);
    expect(nextUrl).not.toBe(beforeUrl);
    expect(updated).toMatchObject({ framework: "react", renders: { format: "structured", version: "2" } });
    expect(events[0]?.changed[0]).toMatchObject({ url: nextUrl, renders: { format: "structured", version: "2" } });
    expect(await assets.hasAsset(nextUrl)).toBe(true);
    expect(await assetText(assets, nextUrl)).toContain("PREBUILT_RENDERER");
  } finally {
    unsubscribe();
    assets.close();
  }
});

type Assignable<From, To> = [From] extends [To] ? true : false;

test("non-component UiModule branches reject renders even via intermediate variables", () => {
  const renders = { format: "structured", version: "1" } as const;
  const base = { version: "1.0.0", renders } as const;
  const validPage = { version: "1.0.0", slot: "page" as const, pageId: "p", page: { id: "p", nodes: [] } };
  const badPage = { ...validPage, renders };
  const badTheme = { ...base, slot: "theme" as const, themeId: "t" };
  const badRenderer = { ...base, slot: "renderer" as const, formats: ["md"], entry: "./r.ts" };
  const ext = {
    entityKind: "item",
    kind: "block" as const,
    label: "L",
    requiresAll: [],
    node: { componentId: "c", instanceId: "i" },
  };
  const badExtension = { ...base, slot: "object-extension" as const, extensionId: "p:ext", extension: ext };
  const badDom = { ...base, slot: "component" as const, componentId: "c", entry: "./c.ts", framework: "dom" as const };
  const valid = { ...base, slot: "component" as const, componentId: "c", entry: "./c.ts", framework: "react" as const };
  const checks: [
    Assignable<typeof validPage, UiModule>,
    Assignable<typeof badPage, UiModule>,
    Assignable<typeof badTheme, UiModule>,
    Assignable<typeof badRenderer, UiModule>,
    Assignable<typeof badExtension, UiModule>,
    Assignable<typeof badDom, UiModule>,
    Assignable<typeof valid, UiModule>,
  ] = [true, false, false, false, false, false, true];
  expect(checks).toEqual([true, false, false, false, false, false, true]);
  expect([validPage, badPage, badTheme, badRenderer, badExtension, badDom, valid]).toHaveLength(7);
});
