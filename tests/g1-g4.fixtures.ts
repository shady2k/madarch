import { runG1G2 } from "../gates/g1-g2.ts";
import { runG3G4 } from "../gates/g3-g4.ts";
import type { Violation } from "../gates/scan.ts";
import * as H from "./harness.ts";

const K = "packages/kernel/src";
const [B, HL, API] = [`${K}/bootstrap.ts`, `${K}/health.ts`, "packages/plugin-api/src/index.ts"];
const [PLG, APP, KP] = ["plugins/demo/src/index.ts", "apps/madarch/src/main.ts", "packages/kernel/package.json"];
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
    '{"exports":{".":"./src/bootstrap.ts"}}',
    KP,
    '{"exports":{".":"./src/bootstrap.ts","./h":"./src/health.ts"}}',
    "G2/closed-exports",
  ],
];
const SW = 'export const f = (k: string) => { switch (k) { case "commit": return 1; default: return 0; } };';
const G34: Row[] = [
  [HL, "export const s = 1;", HL, "export const db = Bun.SQL;", "G3/no-bun-sql"],
  [PLG, "export const id = 1;", PLG, 'import * as db from "pg/pool"; export const x = db;', "G3/no-storage-dep"],
  [PLG, "export const id = 1;", PLG, 'export { Graph } from "typegraph";', "G3/no-storage-dep"],
  [PLG, 'export const m = "hi " + "all";', PLG, "export const q = `SELECT\n  id\nFROM\n  items`;", "G3/no-sql-literal"],
  [HL, "export interface Unit { id: string }", HL, "export interface Task { id: string }", "G4/no-domain-term"],
  [API, "export const registry = 1;", API, "export const tracker = 1;", "G4/no-domain-term"],
  [HL, 'export const f = (k: string) => k === "a";', HL, SW, "G4/no-domain-branch"],
];
function runRows(run: (d: string) => Violation[], rows: Row[]): number {
  let pairs = 0;
  for (const [pf, pc, ff, fc, r] of rows) {
    pairs += H.runPair(
      () => H.withTempDir(H.copyBase({ [pf]: `${pc}\n` }), (d) => H.assertPass(run(d), `${r} pass`)),
      () => H.withTempDir(H.copyBase({ [ff]: `${fc}\n` }), (d) => H.assertRule(run(d), r, ff, 1, `${r} fail`)),
    );
  }
  return pairs;
}
function runAliasPair(dc: string[]): number {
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
  return H.runPair(
    () =>
      H.withTempDir(H.copyBase(ap), (d) => {
        H.assertPass(runG1G2(d), "alias G1/kernel-dag pass");
        H.assertDepcruisePass(H.runBin("depcruise", dc, d), "alias depcruise pass");
      }),
    () =>
      H.withTempDir(H.copyBase(af), (d) => {
        H.assertRule(runG1G2(d), "G1/kernel-dag", B, 1, "alias G1/kernel-dag fail");
        H.assertDepcruise(H.runBin("depcruise", dc, d), "kernel-dag-bootstrap", B, `${K}/composition.ts`);
      }),
  );
}
function runDepcruisePairs(): number {
  const dc = ["--config", ".dependency-cruiser.cjs", "--output-type", "json", "packages"];
  const [pa, pb] = ["packages/plugin-api/src/a.ts", "packages/plugin-api/src/b.ts"];
  const ok = {
    [pa]: "export type A = { id: string };\n",
    [pb]: 'import type { A } from "./a.ts";\nexport type B = { a: A };\n',
  };
  const cyc = {
    [pa]: 'import type { B } from "./b.ts";\nexport type A = { b?: B };\n',
    [pb]: 'import type { A } from "./a.ts";\nexport type B = { a?: A };\n',
  };
  const cyclePair = H.runPair(
    () => H.withTempDir(H.copyBase(ok), (d) => H.assertDepcruisePass(H.runBin("depcruise", dc, d), "cycle pass")),
    () => H.withTempDir(H.copyBase(cyc), (d) => H.assertDepcruise(H.runBin("depcruise", dc, d), "no-circular", pa, pb)),
  );
  return cyclePair + runAliasPair(dc);
}
export function runG1ToG4Fixtures(): number {
  return runRows(runG1G2, G12) + runRows(runG3G4, G34) + runDepcruisePairs();
}
