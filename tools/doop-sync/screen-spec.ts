import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Writer } from "./cli-commands.ts";
import { DEFAULT_HTML_FIXTURES_DIR, fixtureHtmlPath, loadDoopHtmlFixture } from "./html-fixtures.ts";
import { routesSchema } from "./screen-model.ts";
import type { Box, Instance, Reference, Route, ScreenContract, ScreenIndex } from "./screen-model.ts";
import type { JsonArray, JsonObject, JsonValue } from "./security.ts";

const help = `Usage: bun tools/doop-sync/run.ts screen-spec --snapshot FILE [--snapshot FILE ...] [--routes FILE] [--out DIR] [--include-draft] [--write]

Import a local batch of Doop inspections or frame exports. A route binding
groups reference frame IDs into a screen and defines its live fixtures.
Routed drafts are always included. Use --include-draft to import unbound
drafts as standalone contracts. Use --write to save contracts
and index.json. By default the generated index is printed to stdout.`;
function record(value: JsonValue | undefined): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a Doop JSON object");
  return value as JsonObject;
}
function id(value: JsonValue | undefined): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(value) || value === "index") {
    throw new Error(`Invalid Doop or screen ID: ${JSON.stringify(value)}`);
  }
  return value;
}
function number(value: JsonValue | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Expected a finite geometry value");
  return value;
}
function bbox(value: JsonValue | undefined): Box | null {
  if (value == null) return null;
  const { x, y, w, h } = record(value);
  return { x: number(x), y: number(y), w: number(w), h: number(h) };
}
function array(value: JsonValue | undefined): JsonArray {
  if (!Array.isArray(value)) throw new Error("Expected a Doop array");
  return value as JsonArray;
}
function instance(value: JsonValue | undefined, slot: string): Instance {
  const item = record(value);
  const children = Object.entries(record(item.slots ?? {})).flatMap(([name, nodes]) =>
    array(nodes).map((child) => instance(child, name)),
  );
  return {
    componentId: id(item.componentId),
    slot,
    props: record(item.props ?? {}),
    bbox: bbox(item.bbox),
    children,
  };
}
function reference(value: JsonValue | undefined): Reference {
  const raw = record(value);
  const frameId = id(raw.frameId ?? raw.id);
  const viewport = record(raw.viewport ?? raw.document ?? raw);
  const revision = raw.revision ?? raw.updatedAt;
  if (typeof revision !== "string" || !revision.trim()) throw new Error(`Frame ${frameId} needs a revision`);
  return {
    frameId,
    revision,
    viewport: { width: number(viewport.width), height: number(viewport.height) },
    instances: array(raw.instances).map((item) => instance(item, "root")),
  };
}
function componentRevision(value: JsonValue | undefined, componentId: string): string {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  throw new Error(`Component ${componentId} needs a revision`);
}
function readExport(path: string) {
  const data = record(JSON.parse(readFileSync(path, "utf8")) as JsonValue);
  const components = array(data.components ?? []).map((value) => {
    const raw = record(value);
    return {
      componentId: id(raw.componentId),
      frameId: id(raw.frameId),
      revision: componentRevision(raw.revision, id(raw.componentId)),
    };
  });
  const frames = array(data.frames ?? [data]).map((value) => ({
    frame: reference(value),
    draft: record(value).statusCategory === "draft",
  }));
  return { canvasId: id(data.canvasId), frames, components };
}
function bindRoute(route: Route, canvasId: string, frames: Map<string, Reference>): ScreenContract {
  const frameIds = [...new Set(route.fixtures.flatMap((fixture) => fixture.frameIds))];
  const references = frameIds.map((frameId) => {
    const frame = frames.get(id(frameId));
    if (!frame) throw new Error(`Unknown frame ${frameId} in ${route.screenId}`);
    return frame;
  });
  return { screenId: id(route.screenId), canvasId, fixtures: route.fixtures, frames: references };
}
function componentIds(instances: Instance[]): string[] {
  return instances.flatMap((item) => [item.componentId, ...componentIds(item.children)]);
}
function singleCanvas(exports: ReturnType<typeof readExport>[]): string {
  const canvasId = exports[0]?.canvasId;
  if (!canvasId || exports.some((snapshot) => snapshot.canvasId !== canvasId))
    throw new Error("Exports must share a canvas");
  return canvasId;
}
function buildContracts(paths: readonly string[], routes: readonly Route[], includeDraft: boolean) {
  const exports = paths.map(readExport);
  const canvasId = singleCanvas(exports);
  const routed = new Set(routes.flatMap((route) => route.fixtures.flatMap((fixture) => fixture.frameIds)));
  const frames = new Map(
    exports.flatMap((snapshot) =>
      snapshot.frames
        .filter(({ frame, draft }) => !draft || includeDraft || routed.has(frame.frameId))
        .map(({ frame }) => [frame.frameId, frame]),
    ),
  );
  const contracts = routes.map((route) => bindRoute(route, canvasId, frames));
  const components = new Map(
    exports.flatMap((snapshot) => snapshot.components.map((component) => [component.componentId, component])),
  );
  for (const contract of contracts) {
    const used = new Set(contract.frames.flatMap((frame) => componentIds(frame.instances)));
    const sources = [...components.values()].filter((source) => used.has(source.componentId));
    if (sources.length) contract.components = sources;
  }
  const bound = new Set(contracts.flatMap((contract) => contract.frames.map((frame) => frame.frameId)));
  for (const frame of frames.values()) {
    if (!bound.has(frame.frameId)) contracts.push({ screenId: frame.frameId, canvasId, frames: [frame], fixtures: [] });
  }
  if (new Set(contracts.map(({ screenId }) => screenId)).size !== contracts.length)
    throw new Error("Duplicate screen ID");
  return contracts.sort((left, right) => left.screenId.localeCompare(right.screenId, "en"));
}
function save(dir: string, contracts: ScreenContract[], index: ScreenIndex) {
  mkdirSync(dir, { recursive: true });
  const write = (name: string, value: ScreenContract | ScreenIndex) => {
    writeFileSync(join(dir, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`);
  };
  for (const contract of contracts) write(contract.screenId, contract);
  write("index", index);
}

function validateFixtureHtmlRefs(screenId: string, fixture: Route["fixtures"][number]): void {
  for (const ref of fixture.htmlFixtures ?? []) {
    if (!ref.path) continue;
    const expected = fixtureHtmlPath(ref.frameId, DEFAULT_HTML_FIXTURES_DIR);
    if (ref.path !== expected) {
      throw new Error(
        `Invalid htmlFixture path for ${screenId}/${fixture.id} (${ref.frameId}): expected ${expected}, got ${ref.path}`,
      );
    }
    loadDoopHtmlFixture(ref.frameId, DEFAULT_HTML_FIXTURES_DIR);
  }
}

function validateHtmlFixtures(routes: readonly Route[]): void {
  for (const route of routes) {
    for (const fixture of route.fixtures) {
      validateFixtureHtmlRefs(route.screenId, fixture);
    }
  }
}

function readRoutes(path: string): readonly Route[] {
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const parsed = routesSchema.parse(raw);
  validateHtmlFixtures(parsed);
  return parsed;
}

export function runScreenSpec(args: readonly string[], out: Writer): number {
  const { values } = parseArgs({
    args: [...args],
    options: {
      snapshot: { type: "string", multiple: true },
      routes: { type: "string" },
      out: { type: "string", default: "design/doop-spec" },
      write: { type: "boolean" },
      "include-draft": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    out(help);
    return 0;
  }
  if (!values.snapshot?.length) throw new Error(help);
  const routes = values.routes ? readRoutes(values.routes) : [];
  const contracts = buildContracts(values.snapshot, routes, values["include-draft"] ?? false);
  const index = Object.fromEntries(
    contracts.map(({ screenId, fixtures, frames }) => [
      screenId,
      { fixtures, frames: frames.map(({ frameId, revision, viewport }) => ({ frameId, revision, viewport })) },
    ]),
  );
  if (values.write) save(values.out, contracts, index);
  else out(JSON.stringify(index, null, 2));
  return 0;
}
