import { runG1G2 } from "../gates/g1-g2.ts";
import { runG3G4 } from "../gates/g3-g4.ts";
import type { Violation } from "../gates/scan.ts";
import { runMatrixFixtures } from "./g1-g2-matrix.fixtures.ts";
import { runG3G4DomainFixtures } from "./g3-g4-domain.fixtures.ts";
import { runG3G4StorageFixtures } from "./g3-g4-storage.fixtures.ts";
import * as H from "./harness.ts";
import { runAsyncPair, runDepcruise, withAsyncTempDir } from "./tool-runners.ts";

const K = "packages/kernel/src";
const [B, HL, API] = [`${K}/bootstrap.ts`, `${K}/health.ts`, "packages/plugin-api/src/index.ts"];
const [PLG, APP, KP] = ["plugins/data/demo/src/index.ts", "apps/madarch/src/main.ts", "packages/kernel/package.json"];
const [K_TSX, PLG_TSX, PLG_JSX, APP_TSX] = [
  `${K}/view.tsx`,
  "plugins/data/demo/src/view.tsx",
  "plugins/storage/postgres/src/view.jsx",
  "apps/madarch/src/view.tsx",
];
const BK = "export function createKernel(): void {}";
type Row = [string, string, string, string, string];
const G12: Row[] = [
  [B, 'import "./health.ts";', `${K}/capabilities.ts`, 'import "@madarch/kernel/bootstrap";', "G1/kernel-dag"],
  [HL, "export const ok = 1;", HL, "export const f = (p: string) => import(p);", "G1/no-dynamic-import"],
  [APP, 'import "@madarch/kernel";', APP, 'import "@madarch/kernel/src/health";', "G2/no-deep-import"],
  [
    API,
    "export interface Plugin { id: string }",
    API,
    'export type { C } from "@deepseek-ai/cordis";',
    "G2/no-cordis-leak",
  ],
  [B, BK, B, 'export { helper } from "./health.ts";', "G2/public-surface"],
  [B, BK, B, 'export * from "./health.ts";', "G2/public-surface"],
  [
    KP,
    '{"name":"@madarch/kernel","exports":{".":"./src/bootstrap.ts"}}',
    KP,
    '{"name":"@madarch/kernel","exports":{".":"./src/bootstrap.ts","./h":"./src/health.ts"}}',
    "G2/closed-exports",
  ],
  [
    APP_TSX,
    'import "@madarch/kernel"; export const V = () => <Box />;',
    APP_TSX,
    'import "@madarch/kernel/src/health"; export const V = () => <Box />;',
    "G2/no-deep-import",
  ],
  [
    PLG_JSX,
    "export const V = () => <Box />;",
    PLG_JSX,
    'export const V = () => <Box onClick={() => import("x")} />;',
    "G1/no-dynamic-import",
  ],
];
const SW = 'export const f = (k: string) => { switch (k) { case "commit": return 1; default: return 0; } };';
const G34: Row[] = [
  [HL, "export const s = 1;", HL, "export const db = Bun.SQL;", "G3/no-bun-sql"],
  [PLG, "export const id = 1;", PLG, 'import * as db from "pg/pool"; export const x = db;', "G3/no-storage-dep"],
  [PLG, "export const id = 1;", PLG, 'export { Graph } from "typegraph";', "G3/no-storage-dep"],
  [PLG, 'export const m = "hi " + "all";', PLG, "export const q = `SELECT\n  id\nFROM\n  items`;", "G3/no-sql-literal"],
  [PLG, 'let q = ""; q = "hello world";', PLG, 'let q = ""; q = "SELECT id FROM items";', "G3/no-sql-literal"],
  [
    PLG,
    'const o = { q: "" }; o.q = "hello";',
    PLG,
    'const o = { q: "" }; o.q = "DELETE FROM items";',
    "G3/no-sql-literal",
  ],
  [PLG, 'let q = ""; q += `hi ${x}`;', PLG, 'let q = ""; q += `SELECT id FROM ${t}`;', "G3/no-sql-literal"],
  [
    PLG,
    'let q = ""; q = ("hi " + ("all " + x));',
    PLG,
    'let q = ""; q = ("SELECT " + ("id " + `FROM ${t}`));',
    "G3/no-sql-literal",
  ],
  [
    PLG,
    'let label = ""; label = "Update " + section + " settings";',
    PLG,
    'let q = ""; q = "UPDATE " + table + " SET a = 1";',
    "G3/no-sql-literal",
  ],
  [
    PLG_TSX,
    'export const V = () => <Box label={"hi " + "all"} />;',
    PLG_TSX,
    'export const V = () => <Box label={"SELECT id " + "FROM items"} />;',
    "G3/no-sql-literal",
  ],
  [HL, "export interface Unit { id: string }", HL, "export interface Task { id: string }", "G4/no-domain-term"],
  [API, "export const registry = 1;", API, "export const tracker = 1;", "G4/no-domain-term"],
  [HL, 'export const f = (k: string) => k === "a";', HL, SW, "G4/no-domain-branch"],
  [K_TSX, "export const Unit = () => <Box />;", K_TSX, "export const Task = () => <Box />;", "G4/no-domain-term"],
  [
    K_TSX,
    'export const V = (k: string) => <Box ok={k === "a"} />;',
    K_TSX,
    'export const V = (k: string) => <Box ok={k === "commit"} />;',
    "G4/no-domain-branch",
  ],
];
const G12_BASE = {
  "tsconfig.json":
    '{"compilerOptions":{"moduleResolution":"Bundler","baseUrl":".","paths":{"@madarch/kernel":["packages/kernel/src/bootstrap.ts"]}}}',
  [B]: "export {};\n",
};
function runRows(run: (d: string) => Violation[], rows: Row[], ex: Record<string, string> = {}): number {
  let pairs = 0;
  for (const [pf, pc, ff, fc, r] of rows) {
    pairs += H.runPair(
      () => H.withTempDir(H.copyBase({ ...ex, [pf]: `${pc}\n` }), (d) => H.assertPass(run(d), `${r} pass`)),
      () =>
        H.withTempDir(H.copyBase({ ...ex, [ff]: `${fc}\n` }), (d) => {
          const vs = run(d);
          H.assertRule(vs, r, ff, 1, `${r} fail`);
          if (vs.filter((v) => v.rule === r).length !== 1) throw new Error(`Expected 1 (${r}): ${JSON.stringify(vs)}`);
        }),
    );
  }
  return pairs;
}
function runCyclePair(): Promise<number> {
  const [pa, pb] = ["packages/plugin-api/src/a.ts", "packages/plugin-api/src/b.ts"];
  const ok = {
    [pa]: "export type A = { id: string };\n",
    [pb]: 'import type { A } from "./a.ts";\nexport type B = { a: A };\n',
  };
  const cyc = {
    [pa]: 'import type { B } from "./b.ts";\nexport type A = { b?: B };\n',
    [pb]: 'import type { A } from "./a.ts";\nexport type B = { a?: A };\n',
  };
  return runAsyncPair(
    () =>
      withAsyncTempDir(H.copyBase(ok), async (d) => {
        H.assertPass(runG1G2(d), "cycle G1 pass");
        H.assertDepcruisePass(await runDepcruise("packages", d), "cycle pass");
      }),
    () =>
      withAsyncTempDir(H.copyBase(cyc), async (d) => {
        H.assertRule(runG1G2(d), "G1/no-cycle", pb, 1, "cycle G1 fail");
        H.assertDepcruise(await runDepcruise("packages", d), "no-circular", pa, pb);
      }),
  );
}
function runSupervisorTracingPair(): Promise<number> {
  const [tr, act, sup] = [`${K}/tracing.ts`, `${K}/activation.ts`, `${K}/supervisor.ts`];
  const ok = { [tr]: "export const t = 1;\n", [act]: 'import { t } from "./tracing.ts";\nexport const a = t;\n' };
  const bad = { [tr]: "export const t = 1;\n", [sup]: 'import { t } from "./tracing.ts";\nexport const s = t;\n' };
  return runAsyncPair(
    () =>
      withAsyncTempDir(H.copyBase(ok), async (d) => {
        H.assertPass(runG1G2(d), "activation->tracing G1 pass");
        H.assertDepcruisePass(await runDepcruise("packages", d), "activation->tracing depcruise pass");
      }),
    () =>
      withAsyncTempDir(H.copyBase(bad), async (d) => {
        H.assertRule(runG1G2(d), "G1/kernel-dag", sup, 1, "supervisor->tracing G1 fail");
        H.assertDepcruise(await runDepcruise("packages", d), "kernel-dag-supervisor", sup, tr);
      }),
  );
}
async function runDepcruisePairs(): Promise<number> {
  const tsCfg =
    '{"compilerOptions":{"moduleResolution":"Bundler","baseUrl":".","paths":{"#k/*":["packages/kernel/src/*"]}}}';
  const ap = {
    "tsconfig.json": tsCfg,
    [HL]: "export const h = 1;\n",
    [B]: 'import { h } from "#k/health.ts";\nexport const createKernel = () => h;\n',
  };
  const af = {
    "tsconfig.json": tsCfg,
    [`${K}/composition.ts`]: "export const c = 1;\n",
    [B]: 'import { c } from "#k/composition.ts";\nexport const createKernel = () => c;\n',
  };
  const alias = await runAsyncPair(
    () =>
      withAsyncTempDir(H.copyBase(ap), async (d) => {
        H.assertPass(runG1G2(d), "alias G1/kernel-dag pass");
        H.assertDepcruisePass(await runDepcruise("packages", d), "alias depcruise pass");
      }),
    () =>
      withAsyncTempDir(H.copyBase(af), async (d) => {
        H.assertRule(runG1G2(d), "G1/kernel-dag", B, 1, "alias G1/kernel-dag fail");
        H.assertDepcruise(await runDepcruise("packages", d), "kernel-dag-bootstrap", B, `${K}/composition.ts`);
      }),
  );
  return (await runCyclePair()) + alias + (await runSupervisorTracingPair());
}
async function runBoundaryExtPairs(): Promise<number> {
  const [hx, bx] = [`${K}/health.tsx`, `${K}/bootstrap.tsx`];
  const tsxOk = {
    [hx]: "export const H = () => <Box />;\n",
    [bx]: 'import { H } from "./health.tsx";\nexport const B = () => <H />;\n',
  };
  const tsxBad = {
    [bx]: "export const B = () => <Box />;\n",
    [hx]: 'import { B } from "./bootstrap.tsx";\nexport const H = () => <B />;\n',
  };
  const [ma, mb] = ["plugins/storage/postgres/src/a.mjs", "plugins/data/graph/src/b.mjs"];
  const mjsOk = { [API]: "export {};\n", [ma]: "export const a = 1;\n", [mb]: "export const b = 2;\n" };
  const mjsBad = {
    [API]: "export {};\n",
    [ma]: 'import { b } from "../../../data/graph/src/b.mjs";\nexport const a = b;\n',
    [mb]: "export const b = 2;\n",
  };
  const tsx = await runAsyncPair(
    () =>
      withAsyncTempDir(H.copyBase(tsxOk), async (d) =>
        H.assertDepcruisePass(await runDepcruise("packages", d), "tsx dag pass"),
      ),
    () =>
      withAsyncTempDir(H.copyBase(tsxBad), async (d) =>
        H.assertDepcruise(await runDepcruise("packages", d), "kernel-dag-leaves", hx, bx),
      ),
  );
  const mjs = await runAsyncPair(
    () =>
      withAsyncTempDir(H.copyBase(mjsOk), async (d) =>
        H.assertDepcruisePass(await runDepcruise("plugins", d), "mjs pass"),
      ),
    () =>
      withAsyncTempDir(H.copyBase(mjsBad), async (d) =>
        H.assertDepcruise(await runDepcruise("plugins", d), "plugins-isolated", ma, mb),
      ),
  );
  return tsx + mjs;
}
export async function runG1ToG4Fixtures(): Promise<number> {
  return (
    runRows(runG1G2, G12, G12_BASE) +
    runRows(runG3G4, G34) +
    (await runDepcruisePairs()) +
    (await runBoundaryExtPairs()) +
    (await runMatrixFixtures()) +
    runG3G4StorageFixtures() +
    runG3G4DomainFixtures()
  );
}
