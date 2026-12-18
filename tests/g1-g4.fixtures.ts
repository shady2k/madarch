import { runG1G2 } from "../gates/g1-g2.ts";
import { runG3G4 } from "../gates/g3-g4.ts";
import type { Violation } from "../gates/scan.ts";
import { assertPass, assertRule, copyBase, runBin, withTempDir } from "./harness.ts";

const K = "packages/kernel/src";
const API = "packages/plugin-api/src/index.ts";
const PLG = "plugins/demo/src/index.ts";
const APP = "apps/madarch/src/main.ts";

const G12: Array<[string, string, string, string, string]> = [
  [
    `${K}/bootstrap.ts`,
    'import "./health.ts";',
    `${K}/capabilities.ts`,
    'import "@madarch/kernel/bootstrap";',
    "G1/kernel-dag",
  ],
  [
    `${K}/health.ts`,
    "export const ok = 1;",
    `${K}/health.ts`,
    "export const f = (p: string) => import(p);",
    "G1/no-dynamic-import",
  ],
  [APP, 'import "@madarch/kernel";', APP, 'import "@madarch/kernel/src/health";', "G2/no-deep-import"],
  [API, "export interface P { id: string }", API, 'export type { C } from "@deepseek-ai/cordis";', "G2/no-cordis-leak"],
  [
    `${K}/bootstrap.ts`,
    "export function start(): void {}",
    `${K}/bootstrap.ts`,
    "export function __forTest(): void {}",
    "G2/public-surface",
  ],
  [
    "packages/kernel/package.json",
    '{"exports":{".":"./src/bootstrap.ts"}}',
    "packages/kernel/package.json",
    '{"exports":{"./*":"./src/*"}}',
    "G2/closed-exports",
  ],
];

const G34: Array<[string, string, string, string, string]> = [
  [`${K}/health.ts`, "export const s = 1;", `${K}/health.ts`, "export const db = Bun.SQL;", "G3/no-bun-sql"],
  [PLG, "export const id = 1;", PLG, 'import * as db from "pg"; export const x = db;', "G3/no-storage-dep"],
  [PLG, "export const id = 1;", PLG, 'export { Graph } from "typegraph";', "G3/no-storage-dep"],
  [PLG, 'export const m = "hi " + "all";', PLG, 'export const q = "SELECT * " + "FROM t";', "G3/no-sql-literal"],
  [
    `${K}/health.ts`,
    "export interface Unit { id: string }",
    `${K}/health.ts`,
    "export interface Task { id: string }",
    "G4/no-domain-term",
  ],
  [API, "export const registry = 1;", API, "export const tracker = 1;", "G4/no-domain-term"],
  [
    `${K}/health.ts`,
    'export const f = (k: string) => k === "plugin";',
    `${K}/health.ts`,
    'export const f = (k: string) => k === "commit";',
    "G4/no-domain-branch",
  ],
];

function runRows(run: (d: string) => Violation[], rows: typeof G12): void {
  for (const [pf, pc, ff, fc, rule] of rows) {
    withTempDir({ [pf]: `${pc}\n` }, (d) => {
      assertPass(run(d), `${rule} pass`);
    });
    withTempDir({ [ff]: `${fc}\n` }, (d) => {
      assertRule(run(d), rule, ff.split("/").pop() ?? ff, `${rule} fail`);
    });
  }
}

function runTypeCyclePair(): void {
  const mk = (a: string, b: string) =>
    copyBase({ "packages/plugin-api/src/a.ts": a, "packages/plugin-api/src/b.ts": b });
  const pass = mk("export type A = { id: string };\n", 'import type { A } from "./a.ts";\nexport type B = { a: A };\n');
  const fail = mk(
    'import type { B } from "./b.ts";\nexport type A = { b?: B };\n',
    'import type { A } from "./a.ts";\nexport type B = { a?: A };\n',
  );
  withTempDir(pass, (d) => {
    const r = runBin("depcruise", ["--config", ".dependency-cruiser.cjs", "packages"], d);
    if (r.status !== 0) throw new Error(`type cycle pass failed: ${r.out}`);
  });
  withTempDir(fail, (d) => {
    const r = runBin("depcruise", ["--config", ".dependency-cruiser.cjs", "packages"], d);
    if (r.status === 0 || !r.out.includes("no-circular")) throw new Error(`type cycle fail: ${r.out}`);
  });
}

export function runG1ToG4Fixtures(): number {
  runRows(runG1G2, G12);
  runRows(runG3G4, G34);
  runTypeCyclePair();
  return G12.length + G34.length + 1;
}
