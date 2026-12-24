import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkTokenBoundary } from "../gates/token-boundary.ts";

const sdk = "packages/plugin-api/src/index.ts";
const graph = "packages/contracts/graph/src/index.ts";
const operations = "packages/contracts/operations/src/index.ts";
const renderer = "plugins/renderer/example/src/index.ts";
const standalone = "plugins/renderer/example/src/local.ts";
const consumer = "plugins/data/example/src/index.ts";

function writeCopies(write: (file: string, content: string) => void): number[] {
  const header = [
    `import { graph } from "../../../../${graph}";`,
    `export type { Graph } from "../../../../${graph}";`,
    `import type { ServiceToken } from "../../../../${sdk}";`,
    'const prefix = "gr" as string;',
    'const joined = "gr" + "aph";',
    "const name = joined;",
    "const cycleA: string = cycleB;",
    "const cycleB: string = cycleA;",
    "export const unresolved = { name: cycleA };",
  ];
  const copies = [
    "export const member = { name: graph.name };",
    "export const spread = { ...graph };",
    "export const template = { name: `${prefix}aph` };",
    'export const computed = { ["name"]: joined };',
    "export const asserted = { name: joined as string };",
    'export const parens = { name: ("gr" + "aph") };',
    'export const checked = { name: ("graph" satisfies string) };',
    'export const cast = { name: <string>"graph" };',
    "export const shorthand = { name };",
    'export const getter = { get name() { return "graph"; } };',
    'export class Field { readonly name = "graph"; }',
    'export class Getter { get name() { return "graph"; } }',
    'export const unversioned = { name: "operations" };',
    'export const own: ServiceToken<unknown> = { name: "unversioned", version: "1.0.0" };',
    'export const ownCopy = { name: "unversioned", version: "1.0.0" } satisfies ServiceToken<unknown>;',
  ];
  write(consumer, [...header, ...copies].join("\n"));
  return copies.map((_, index) => header.length + index + 1);
}

function checkVersionForms(root: string, write: (file: string, content: string) => void): void {
  const file = "plugins/page/demo/src/version-forms.ts";
  const declarations = (suffix: string) => `import type { ServiceToken } from "../../../../${sdk}";
    const raw = { name: "alias${suffix}", version: "1.0.0" };
    const alias = raw;
    export const typed: ServiceToken<unknown> = alias;
    const dependencies = ["dependency${suffix}"];
    export const manifest = { get requires() { return dependencies; } };
    export const module = { get slot() { return "page${suffix}"; }, version: "1.0.0" };
    export class Module { get slot() { return "component${suffix}"; } }`;
  write(file, declarations(""));
  assert.deepEqual(checkTokenBoundary(root), []);
  write(file, declarations(".v1"));
  const violations = checkTokenBoundary(root);
  assert.deepEqual(
    violations.map(({ rule, file: actual, line, message }) => [rule, actual, line, message]),
    [
      ["G2/versioned-capability-name", file, 4, "alias.v1"],
      ["G2/versioned-capability-name", file, 6, "dependency.v1"],
      ["G2/versioned-capability-name", file, 7, "page.v1"],
      ["G2/versioned-capability-name", file, 8, "component.v1"],
    ],
  );
  write(file, declarations(""));
}

function checkWrappedVersions(root: string, write: (file: string, content: string) => void): void {
  const file = "plugins/page/demo/src/wrapped.ts";
  const declarations = (suffix: string) => `import type { ServiceToken } from "../../../../${sdk}";
    declare const enabled: boolean;
    export const token: ServiceToken<unknown> = Object.freeze({ name: "frozen${suffix}", version: "1.0.0" });
    export const manifest = { provides: Object.freeze(["service${suffix}"]), requires: enabled ? ["dependency${suffix}"] : [] };
    export type Slot = { slot: "page${suffix}" | "component" };
    export const contract: ServiceToken<unknown> = { name: "newer", version: "2.0.0" };`;
  write(file, declarations(""));
  assert.deepEqual(checkTokenBoundary(root), []);
  write(file, declarations(".v1") + "\nexport const copy = { name: contract.name, version: contract.version };");
  assert.deepEqual(
    checkTokenBoundary(root).map(({ rule, message }) => [
      rule,
      rule === "G2/no-token-copy" ? message.split(" ")[0] : message,
    ]),
    [
      ["G2/versioned-capability-name", "frozen.v1"],
      ["G2/versioned-capability-name", "service.v1"],
      ["G2/versioned-capability-name", "dependency.v1"],
      ["G2/versioned-capability-name", "page.v1"],
      ["G2/no-token-copy", "newer@2"],
    ],
  );
  write(file, declarations(""));
}

function checkViolations(root: string, write: (file: string, content: string) => void): void {
  write(
    renderer,
    `import type { Graph } from "../../../../${graph}";
     export { operations } from "../../../../${operations}";
     export type GraphAlias = import("../../../../${graph}").Graph;
     export const direct = { name: "graph", version: "1.0.0" };
     export const graphV2: ServiceToken<Graph> = { name: "graph", version: "2.0.0" };`,
  );
  write(standalone, 'const family = "gr";\nexport const privateToken = { name: `${family}aph` };');
  const consumerLines = writeCopies(write);
  const violations = checkTokenBoundary(root);
  assert.deepEqual(
    violations.map(({ rule, file, line }) => [rule, file, line]).sort(),
    [
      ["G2/renderer-no-graph", renderer, 1],
      ["G2/renderer-no-graph", renderer, 2],
      ["G2/renderer-no-graph", renderer, 3],
      ...consumerLines.slice(0, 12).map((line) => ["G2/no-token-copy", consumer, line]),
      ["G2/no-token-copy", renderer, 4],
      ["G2/no-token-copy", standalone, 2],
      ...consumerLines.slice(12).map((line) => ["G2/no-token-copy", consumer, line]),
    ].sort(),
  );
  assert.ok(violations.every(({ severity }) => severity !== "warn"));
}

function writeValid(write: (file: string, content: string) => void): void {
  write(
    sdk,
    `export type ServiceToken<T> = { readonly name: string; readonly version: string; readonly type?: T };
    type Capability = Pick<ServiceToken<unknown>, "name" | "version"> & { extensions?: readonly string[] };
    export interface PluginManifest { id: string; version: string; requires: readonly Capability[]; provides: readonly Capability[]; optional?: readonly Capability[]; }`,
  );
  write(
    graph,
    `import type { ServiceToken } from "../../../../${sdk}";
     export interface Graph {}
     export const graph: ServiceToken<Graph> = { name: "graph", version: "1.0.0" };`,
  );
  write(
    operations,
    `import type { ServiceToken } from "../../../../${sdk}";
     export const operations: ServiceToken<unknown> = { name: "operations", version: "1.0.0" };`,
  );
  write(renderer, 'export const metadata = { name: "foo" };');
  write(
    consumer,
    `import { graph } from "../../../../${graph}";
     export { graph } from "../../../../${graph}";
     export type { Graph } from "../../../../${graph}";
     export const local = graph;
     export const manifest = { provides: ["slot"], requires: [graph], optional: ["operations"] };
     export const module = { slot: "page", version: "1.0.0" };
     export const metadata = { name: "foo" };`,
  );
}

function checkManifestReferences(root: string, write: (file: string, content: string) => void): void {
  const file = "plugins/data/example/src/manifest.ts";
  write(
    file,
    `import { graph } from "../../../../${graph}";
    import type { PluginManifest, ServiceToken } from "../../../../${sdk}";
    export const manifest: PluginManifest = {
      id: "fixture", version: "1.0.0",
      provides: [{ ...graph, extensions: ["event"] }],
      requires: [{ ...graph }], optional: [{ name: graph.name, version: graph.version }],
    };
    export const fake = { provides: [{ ...graph }] };
    export const duplicate: ServiceToken<unknown> = { ...graph };
    export const nested = { ...manifest, provides: [{ ...graph } satisfies ServiceToken<unknown>] } satisfies PluginManifest;`,
  );
  const app = "apps/example/src/grants.ts";
  write(
    app,
    `import { graph } from "../../../${graph}";
    export const wiring = { grants: { plugin: { provide: [{ ...graph, extensions: [] }] } } };
    export const fake = { grants: { plugin: { provide: [{ ...graph, name: graph.name }] } } };`,
  );
  assert.deepEqual(
    checkTokenBoundary(root)
      .filter((v) => v.file === app)
      .map(({ rule, line }) => [rule, line]),
    [["G2/no-token-copy", 3]],
  );
  write(app, "");
  assert.deepEqual(
    checkTokenBoundary(root)
      .filter((v) => v.file === file)
      .map(({ rule, line }) => [rule, line]),
    [
      ["G2/no-token-copy", 8],
      ["G2/no-token-copy", 9],
      ["G2/no-token-copy", 10],
    ],
  );
}

function checkManifestVersions(root: string, write: (file: string, content: string) => void): void {
  const manifest = "plugins/page/demo/src/manifest.ts";
  write(
    manifest,
    `import type { PluginManifest } from "../../../../${sdk}";
    const base = { id: "demo", requires: [], provides: [] };
    export const missing: PluginManifest = { ...base };
    export const malformed: PluginManifest = { ...base, version: "latest" };
    export const valid: PluginManifest = { ...base, version: "0.3.0" };`,
  );
  assert.deepEqual(
    checkTokenBoundary(root, true).map(({ file, line }) => [file, line]),
    [
      [manifest, 3],
      [manifest, 4],
    ],
  );
}

export function runTokenBoundaryFixtures(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-token-boundary-"));
  function write(file: string, content: string): void {
    const destination = path.join(root, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, content);
  }
  try {
    writeValid(write);
    assert.deepEqual(checkTokenBoundary(root), []);
    checkManifestReferences(root, write);
    write("plugins/data/example/src/manifest.ts", "");
    checkVersionForms(root, write);
    checkWrappedVersions(root, write);
    checkViolations(root, write);
    checkManifestVersions(root, write);
    const versions = "plugins/page/demo/src/versions.ts";
    write(
      versions,
      `import type { ServiceToken } from "../../../../${sdk}";
      const old = "old" + ".v1";
      const ref = { name: "legacy.v2", version: "2.0.0" };
      const refs = [ref, ...[old]];
      export const token: ServiceToken<unknown> = { name: old, version: "1.0.0" };
      export const manifest = { provides: [old], requires: refs, optional: [ref] };
      export const ui = { slot: "component.v3", version: "3.0.0" };`,
    );
    assert.deepEqual(
      checkTokenBoundary(root)
        .filter(({ rule }) => rule === "G2/versioned-capability-name")
        .map(({ message }) => message),
      ["old.v1", "old.v1", "legacy.v2", "old.v1", "legacy.v2", "component.v3"],
    );
    console.log("Renderer graph access and token ownership fixtures passed");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
