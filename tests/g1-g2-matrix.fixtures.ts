import { runG1G2 } from "../gates/g1-g2.ts";
import * as H from "./harness.ts";

const [ST, GR, PG, TG, OP] = [
  "packages/contracts/storage/src/index.ts",
  "packages/contracts/graph/src/index.ts",
  "plugins/postgres/src/internal.ts",
  "plugins/typegraph/src/internal.ts",
  "plugins/operations/src/internal.ts",
];
const [APP, API, PG_IDX, PG_PKG, ST_PKG] = [
  "apps/madarch/src/main.ts",
  "packages/plugin-api/src/index.ts",
  "plugins/postgres/src/index.ts",
  "plugins/postgres/package.json",
  "packages/contracts/storage/package.json",
];
const [K_COMP, K_HL] = ["packages/kernel/src/composition.ts", "packages/kernel/src/health.ts"];
const IMP_ST = 'import type { Storage } from "@madarch/contract-storage"; export type T = Storage;';
const IMP_GR = 'import type { Graph } from "@madarch/contract-graph"; export type T = Graph;';
const IMP_PG = 'import { createPostgres } from "@madarch/plugin-postgres"; void createPostgres;';
const IMP_K = 'import { createKernel } from "@madarch/kernel"; void createKernel;';
const RE_ST = 'export type { Storage } from "@madarch/contract-storage";';
const RE_GR = 'export type { Graph } from "@madarch/contract-graph";';
const TYPE_API = 'import type { ServiceToken } from "@madarch/plugin-api"; export type Storage = ServiceToken<string>;';
const VAL_API = 'import { Plugin } from "@madarch/plugin-api"; export type Storage = Plugin;';
const API_BAD = 'import type { Kernel } from "@madarch/kernel"; export type Disposable = () => Kernel;';
const APP_BAD = 'import { storage } from "@madarch/contract-storage"; void storage;';
const DEEP_ST =
  'import type { Storage } from "../../../packages/contracts/storage/src/secret.ts"; export type T = Storage;';
const PG_M = '"name":"@madarch/plugin-postgres","exports":{".":"./src/index.ts"}';
const ST_M = '"name":"@madarch/contract-storage","exports":{".":"./src/index.ts"}';
const PG_WC = '{"name":"@madarch/plugin-postgres","exports":{"./*":"./src/*.ts"}}';
const ST_BAD = '{"name":"@madarch/storage","exports":{".":"./src/index.ts"}}';
const DEPS_OK = `{${PG_M},"dependencies":{"@madarch/contract-storage":"workspace:*","pg":"8.23.1"}}`;
const DEPS_BAD = `{${PG_M},"dependencies":{"@madarch/contract-storage":"workspace:*","pg":"^8.23.1"}}`;
type Row = [string, string, string, string, string];
const MATRIX: Row[] = [
  [ST, TYPE_API, ST, VAL_API, "G1/contracts-type-only"],
  [PG, RE_ST, PG, RE_GR, "G1/package-boundary"],
  [TG, IMP_ST, TG, IMP_PG, "G1/package-boundary"],
  [OP, IMP_GR, OP, IMP_ST, "G1/package-boundary"],
  [API, "export type Disposable = () => void;", API, API_BAD, "G1/package-boundary"],
  [APP, IMP_PG, APP, APP_BAD, "G1/package-boundary"],
  [APP, IMP_K, APP, "export const leaked = 1;", "G2/public-surface"],
  [
    PG_IDX,
    "export function createPostgres(): void {}",
    PG_IDX,
    "export function createPostgresForTest(): void {}",
    "G2/public-surface",
  ],
  [GR, "export type Graph = string;", GR, "export type Extra = string;", "G2/public-surface"],
  [PG, 'import "pg";', OP, 'import "pg";', "G1/external-dep"],
  [TG, 'import "@nicia-ai/typegraph";', PG, 'import "@nicia-ai/typegraph";', "G1/external-dep"],
  [K_COMP, 'import "@deepseek-ai/cordis";', K_HL, 'import "@deepseek-ai/cordis";', "G1/external-dep"],
  [APP, IMP_K, APP, 'import "zod";', "G1/external-dep"],
  [PG, "export const ok = 1;", PG, 'export const x = require("pg");', "G1/no-dynamic-import"],
  [PG, IMP_ST, PG, DEEP_ST, "G2/no-deep-import"],
  [PG, "export const ok = 1;", "plugins/evil/src/index.ts", "export const ok = 1;", "G1/unknown-package"],
  [PG_PKG, `{${PG_M}}`, PG_PKG, PG_WC, "G2/closed-exports"],
  [ST_PKG, `{${ST_M}}`, ST_PKG, ST_BAD, "G2/package-name"],
  [PG_PKG, DEPS_OK, PG_PKG, DEPS_BAD, "G1/package-deps"],
];
const dcArgs = (dir: string): string[] => ["--config", ".dependency-cruiser.cjs", "--output-type", "json", dir];
function depPair(
  passFiles: Record<string, string>,
  failFiles: Record<string, string>,
  dir: string,
  rules: [string, string, string, string],
): number {
  const [gRule, dcRule, from, to] = rules;
  return H.runPair(
    () =>
      H.withTempDir(H.copyBase(passFiles), (d) => {
        H.assertPass(runG1G2(d), `${gRule} pass`);
        H.assertDepcruisePass(H.runBin("depcruise", dcArgs(dir), d), `${dcRule} pass`);
      }),
    () =>
      H.withTempDir(H.copyBase(failFiles), (d) => {
        H.assertRule(runG1G2(d), gRule, from, 1, `${gRule} fail`);
        H.assertDepcruise(H.runBin("depcruise", dcArgs(dir), d), dcRule, from, to);
      }),
  );
}
function runDepMatrixPairs(): number {
  const sec = "packages/contracts/storage/src/secret.ts";
  const tsCfg =
    '{"compilerOptions":{"moduleResolution":"Bundler","baseUrl":".","paths":{"@madarch/contract-storage":["packages/contracts/storage/src/index.ts"],"@madarch/plugin-postgres":["plugins/postgres/src/index.ts"],"#st-secret":["packages/contracts/storage/src/secret.ts"]}}}';
  const base = {
    "tsconfig.json": tsCfg,
    [ST]: "export type Storage = string;\n",
    [sec]: "export type Secret = string;\n",
    [PG_IDX]: "export function createPostgres(): void {}\n",
  };
  const pgImp = 'import { Pool } from "pg"; export const p = Pool;\n';
  const pgStub = "export const Pool = 1;\n";
  return (
    depPair(
      { ...base, [PG]: `${IMP_ST}\n` },
      { ...base, [PG]: 'import type { Secret } from "#st-secret"; export type T = Secret;\n' },
      "plugins",
      ["G2/no-deep-import", "plugin-postgres-boundary", PG, sec],
    ) +
    depPair(
      { "plugins/postgres/node_modules/pg/index.js": pgStub, [PG]: pgImp },
      { "plugins/operations/node_modules/pg/index.js": pgStub, [OP]: pgImp },
      "plugins",
      ["G1/external-dep", "no-storage-deps-pg", OP, "plugins/operations/node_modules/pg/index.js"],
    ) +
    depPair({ ...base, [APP]: `${IMP_PG}\n` }, { ...base, [APP]: `${IMP_ST}\n` }, "apps", [
      "G1/package-boundary",
      "apps-madarch-boundary",
      APP,
      ST,
    ])
  );
}
export function runMatrixFixtures(): number {
  let pairs = 0;
  for (const [pf, pc, ff, fc, r] of MATRIX) {
    pairs += H.runPair(
      () => H.withTempDir(H.copyBase({ [pf]: `${pc}\n` }), (d) => H.assertPass(runG1G2(d), `${r} pass`)),
      () => H.withTempDir(H.copyBase({ [ff]: `${fc}\n` }), (d) => H.assertRule(runG1G2(d), r, ff, 1, `${r} fail`)),
    );
  }
  return pairs + runDepMatrixPairs();
}
