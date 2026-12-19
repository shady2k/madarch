import { readFileSync } from "node:fs";
import ts from "typescript";
import { checkAppsBoundary } from "../gates/apps-boundary.ts";
import { loadTsOptions, TS_EXTS, walkFiles } from "../gates/scan.ts";
import { assertPass, withTempDir } from "./harness.ts";

const RULE = "G2/apps-no-plugin-impl";
const API = "packages/plugin-api/src/index.ts";
const GRAPH = "packages/contracts/graph/src/index.ts";
const RENDERER = "packages/contracts/renderer/src/index.ts";
const fixture = (name: string): string =>
  readFileSync(new URL(`fixtures/apps-boundary/${name}.ts.txt`, import.meta.url), "utf8");
const source = (file: string): string => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const paths = {
  "@madarch/plugin-api": [API],
  "@madarch/contract-graph": [GRAPH],
  "@madarch/contract-renderer": [RENDERER],
  "@madarch/plugin-graph": ["plugins/graph.ts"],
  "@madarch/plugin-mermaid": ["plugins/render.ts"],
  "@madarch/plugin-archify": ["plugins/render.ts"],
  "@madarch/plugin-likec4": ["plugins/render.ts"],
  "@wiring": ["plugins/wiring.ts"],
};
const base = {
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      target: "es2022",
      module: "esnext",
      moduleResolution: "bundler",
      strict: true,
      types: [],
      paths,
    },
  }),
  [API]: source(API),
  [GRAPH]: source(GRAPH),
  [RENDERER]: `
    import type { ServiceToken } from "@madarch/plugin-api";
    interface Renderer { render(input: string): string; }
    export interface RendererRegistry { list(): readonly Renderer[]; }
    export declare const renderer: ServiceToken<RendererRegistry>;
    export declare const archifyRenderer: ServiceToken<Renderer>;
    export declare const likec4Renderer: ServiceToken<Renderer>;
    export declare const mermaidRenderer: ServiceToken<Renderer>;
    export declare function createRendererRegistry(renderers: readonly (Renderer | undefined)[]): RendererRegistry;
  `,
  "plugins/graph.ts": `
    import type { GraphStorage } from "@madarch/contract-graph";
    import type { Plugin, PluginContext } from "@madarch/plugin-api";
    export declare function createGraph(adapter: GraphStorage | ((c: PluginContext) => GraphStorage)): Plugin;
  `,
  "plugins/render.ts": `
    import type { Plugin } from "@madarch/plugin-api";
    export declare function createMermaid(): Plugin;
    export declare function createArchify(): Plugin;
    export declare function createLikeC4(): Plugin;
  `,
  "plugins/wiring.ts": `
    import type { Plugin, ServiceToken } from "@madarch/plugin-api";
    import type { GraphStorage } from "@madarch/contract-graph";
    interface Custom { fetchData(query: string): Promise<string>; }
    type Token<T> = ServiceToken<T>;
    export declare const key: Token<Custom>;
    export declare function adapter(): GraphStorage;
    export declare function external(): Plugin;
    export declare function createKernel(options: {plugins: readonly Plugin[]; grants: Record<string, {read: string[]; provide: string[]}>}): { start(): void };
    export declare function createWeb(options: { health(): boolean }): Plugin;
    export declare function createEntityFile(options: { filename: string }): Plugin;
  `,
};

const plugin = "plugin object";
const provide = "PluginContext.provide";
const storage = "local service/storage implementation (GraphStorage)";
const header = `import type { Plugin, PluginContext } from "@madarch/plugin-api";
import { adapter, external, key } from "@wiring";
const manifest = { id: "x", requires: [], provides: [] };`;
const shape = "{ manifest, setup() {} }";
type Example = [file: string, code: string, checks: [line: number, message: string][]];

const examples: Example[] = [
  [
    "apps/madarch/src/renderers.ts",
    fixture("renderers"),
    [
      [15, plugin],
      [28, provide],
    ],
  ],
  [
    "apps/madarch/src/memory-graph.ts",
    fixture("memory-graph"),
    [
      [44, "local service/storage implementation (GraphTransaction)"],
      [72, storage],
    ],
  ],
  [
    "apps/other/src/wire-a.ts",
    header +
      `\nexport const part = { manifest, setup(c: PluginContext) { c.provide(key, { async fetchData(q) { return q; } }); } };`,
    [
      [4, plugin],
      [4, provide],
      [4, "local service/storage implementation (Custom)"],
    ],
  ],
  [
    "apps/other/src/untyped.jsx",
    'export const part = { manifest: {id: "x", requires: [], provides: []}, setup(c) { c.provide({name:"x"}, 1); } };',
    [
      [1, plugin],
      [1, provide],
    ],
  ],
  [
    "apps/other/src/wire-b.mts",
    `import type { createGraph as assemble } from "@madarch/plugin-graph";
type Port = Extract<Parameters<typeof assemble>[0], { transaction: unknown }>;
export const build = (): Port => ({
  async transaction() { return { outcome: "committed" }; }, async read() { return []; },
});`,
    [[3, storage]],
  ],
  [
    "apps/other/src/forms.ts",
    header +
      `
type Entry = Plugin;
export const a: Entry = ${shape};
export const b = ${shape} satisfies Plugin;
export const c = ${shape} as Plugin;
export const d = <Plugin>${shape};
export const e = { ...external(), setup() {} };
export const f = { ...external(), manifest };
export class Part { manifest = manifest; setup() {} }
export function publish(c: PluginContext) { c["provide"](key, { async fetchData(q) { return q; } }); }
export const g: ReturnType<typeof adapter> = { async transaction() { return { outcome: "committed" }; }, async read() { return []; } };
export class Data implements ReturnType<typeof adapter> {
  async transaction() { return { outcome: "committed" } as const; }
  async read() { return []; }
}
export const h = { async transaction() { return { outcome: "committed" } as const; }, async read() { return []; } };
export const i: Pick<ReturnType<typeof adapter>, "read"> = { async read() { return []; } };
export const j: Omit<Awaited<ReturnType<typeof adapter>>, "read"> = { async transaction() { return { outcome: "committed" }; } };
export const k: { port: ReturnType<typeof adapter> }["port"] = { async transaction() { return { outcome: "committed" }; }, async read() { return []; } };
export const l = class { manifest = manifest; setup() {} };
export function forward(c: PluginContext) { const register = c.provide; register(key, { async fetchData(q) { return q; } }); }
`,
    [
      [5, plugin],
      [6, plugin],
      [7, plugin],
      [8, plugin],
      [9, plugin],
      [10, plugin],
      [11, plugin],
      [12, provide],
      [13, storage],
      [14, storage],
      [18, storage],
      [19, storage],
      [20, storage],
      [21, storage],
      [22, plugin],
      [23, provide],
    ],
  ],
  [
    "apps/other/src/compose.ts",
    `import type { Plugin } from "@madarch/plugin-api";
import { external, createKernel, createWeb, createEntityFile } from "@wiring";
type Host = Parameters<typeof createWeb>[0];
type Options = Parameters<typeof createEntityFile>[0];
type AppKernel = ReturnType<typeof createKernel>;
const readHost = (): Host => ({ health: () => true });
const options: Options = { filename: "example.json" };
const plugins: Plugin[] = [external(), createWeb(readHost()), createEntityFile(options)];
const all: readonly Plugin[] = plugins;
const grants = { host: { read: [], provide: ["x"] } };
export const manifests = all.map((p) => p.manifest);
export const start = (): AppKernel => createKernel({ plugins, grants });
export function lazyObservability() {
  return { logger: (trace: string) => trace, logs: { subscribe: (callback: () => void) => callback() } };
}
export function waitForShutdown() { return new Promise<void>((resolve) => resolve()); }
`,
    [],
  ],
];

function assertExamples(root: string): void {
  const files = walkFiles(root, TS_EXTS);
  const violations = checkAppsBoundary(root, files, loadTsOptions(root));
  for (const [file, , checks] of examples) {
    const found = violations.filter((entry) => entry.file === file);
    if (!checks.length) assertPass(found, file);
    for (const [line, message] of checks) {
      if (!found.some((entry) => entry.rule === RULE && entry.line === line && entry.message === message)) {
        throw new Error(`Expected ${RULE} ${file}:${String(line)} ${message}\n${JSON.stringify(found)}`);
      }
    }
  }
}

function assertTypeScript(root: string): void {
  const config = loadTsOptions(root);
  const program = ts.createProgram(
    walkFiles(root, TS_EXTS).map((file) => `${root}/${file}`),
    { ...config, allowJs: true },
  );
  const errors = [...program.getSyntacticDiagnostics(), ...program.getSemanticDiagnostics()];
  if (errors.length)
    throw new Error(
      ts.formatDiagnosticsWithColorAndContext(errors, {
        getCurrentDirectory: () => root,
        getCanonicalFileName: (file) => file,
        getNewLine: () => "\n",
      }),
    );
}

export function runAppsBoundaryFixtures(): void {
  const files = Object.fromEntries(examples.map(([file, code]) => [file, code]));
  withTempDir({ ...base, ...files }, (root) => {
    assertTypeScript(root);
    assertExamples(root);
  });
  console.log(`${String(examples.length)} apps boundary fixtures passed`);
}
