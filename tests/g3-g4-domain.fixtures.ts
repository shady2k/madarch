import { runG3G4 } from "../gates/g3-g4.ts";
import * as H from "./harness.ts";

const [K, API] = ["packages/kernel/src/health.ts", "packages/plugin-api/src/index.ts"];
const [CG, CO, CS] = [
  "packages/contracts/graph/src/index.ts",
  "packages/contracts/operations/src/index.ts",
  "packages/contracts/source/src/index.ts",
];
const [GR, OP, DB_BUILD, APP, APP_FILL, PRESET] = [
  "plugins/data/graph/src/a.ts",
  "plugins/platform/operations/src/a.ts",
  "plugins/fill/db-schema/src/builder.ts",
  "apps/madarch/src/main.ts",
  "apps/madarch/src/fill-worker-handler.ts",
  "plugins/preset/product-management/src/preset.ts",
];
const [R_TERM, R_BRANCH] = ["G4/no-domain-term", "G4/no-domain-branch"];
type Row = [string, string, string, string, string];

const DOMAIN_ROWS: Row[] = [
  [K, "export const graphId = 'g1';", K, "export const productId = 'p1';", R_TERM],
  [
    K,
    "export interface Scope { readonly graphId: string; }",
    K,
    "export interface Scope { readonly product: string; }",
    R_TERM,
  ],
  [K, "export const f = (graphId: string) => graphId;", K, "export const f = (repo: string) => repo;", R_TERM],
  [
    API,
    "export type Scope = { readonly graphId: string };",
    API,
    "export type Scope = { readonly productId: string };",
    R_TERM,
  ],
  [API, "export type Scope = { 'graphId': string };", API, "export type Scope = { 'productId': string };", R_TERM],
  [API, "export const scope = { graphId: 'g1' };", API, "export const scope = { productId: 'p1' };", R_TERM],
  [API, "export const scope = { 'graphId': 'g1' };", API, "export const scope = { 'productId': 'p1' };", R_TERM],
  [API, "export const scope = { [`graphId`]: 'g1' };", API, "export const scope = { [`repoId`]: 'r1' };", R_TERM],
  [
    API,
    'export const f = (k: string) => k === "graph";',
    API,
    'export const f = (k: string) => k === "product";',
    R_BRANCH,
  ],
  [
    CG,
    "export interface Scope { readonly graphId: string; }",
    CG,
    "export interface Scope { readonly productId: string; }",
    R_TERM,
  ],
  [CO, "export const graphId = 'g1';", CO, "export const product = 'p1';", R_TERM],
  [GR, "export const reportId = 'r1';", GR, "export const repoId = 'r1';", R_TERM],
  [
    GR,
    "export interface Scope { readonly repository: string; }",
    GR,
    "export interface Scope { readonly repo_id: string; }",
    R_TERM,
  ],
  [GR, "export const fillReportStatus = 'ok';", GR, "export const currentRepoId = 'r1';", R_TERM],
  [GR, "export const reported = true;", GR, "export type Cfg = { readonly repoScope: string };", R_TERM],
  [
    GR,
    "export function open(graphId: string) { return graphId; }",
    GR,
    "export function open(repo: string) { return repo; }",
    R_TERM,
  ],
  [
    OP,
    'export const f = (k: string) => k === "graphId";',
    OP,
    'export const f = (k: string) => k === "productId";',
    R_BRANCH,
  ],
  [
    OP,
    "export const f = (k: string) => k === `graphId`;",
    OP,
    "export const f = (k: string) => k === `productId`;",
    R_BRANCH,
  ],
  [
    OP,
    "export const f = (k: string) => { switch (k) { case `graph`: return 1; default: return 0; } };",
    OP,
    "export const f = (k: string) => { switch (k) { case `repo`: return 1; default: return 0; } };",
    R_BRANCH,
  ],
  [
    OP,
    "export const f = (k: string) => k === `reportId`;",
    OP,
    "export const f = (k: string) => k === `repoId`;",
    R_BRANCH,
  ],
  [APP, "export const graphId = 'g1';", APP, "export const productId = 'p1';", R_TERM],
  [
    APP,
    'export const f = (k: string) => k === "graph";',
    APP,
    'export const f = (k: string) => k === "repo";',
    R_BRANCH,
  ],
  [
    CS,
    'export const f = (k: string) => k === "git-repo";',
    CS,
    'export const f = (k: string) => k === "repo";',
    R_BRANCH,
  ],
  [
    CS,
    'export const f = (k: string) => k === "git-repo";',
    CS,
    "export interface Scope { readonly repoId: string; }",
    R_TERM,
  ],
  [
    DB_BUILD,
    "export function build(repo: string) { return repo; }",
    DB_BUILD,
    "export function build(repoId: string) { return repoId; }",
    R_TERM,
  ],
  [
    DB_BUILD,
    "export function build(repo: string) { return repo; }",
    DB_BUILD,
    'export const f = (k: string) => k === "repo";',
    R_BRANCH,
  ],
  [
    APP_FILL,
    'export const f = (id: string) => { switch (id) { case "repo": return 1; default: return 0; } };',
    APP_FILL,
    "export const scope = { repoId: 'r1' };",
    R_TERM,
  ],
  [
    APP_FILL,
    'export const f = (id: string) => { switch (id) { case "repo": return 1; default: return 0; } };',
    APP_FILL,
    "export const repo = 'r1';",
    R_TERM,
  ],
  [PRESET, "export const g = { 'product-management': 1 };", PRESET, "export const g = { productId: 1 };", R_TERM],
];

export function runG3G4DomainFixtures(): number {
  return DOMAIN_ROWS.reduce(
    (n, [pf, pc, ff, fc, r]) =>
      n +
      H.runPair(
        () => H.withTempDir(H.copyBase({ [pf]: `${pc}\n` }), (d) => H.assertPass(runG3G4(d), `${r} pass`)),
        () =>
          H.withTempDir(H.copyBase({ [ff]: `${fc}\n` }), (d) => {
            const vs = runG3G4(d);
            H.assertRule(vs, r, ff, 1, `${r} fail`);
            if (vs.filter((v) => v.rule === r).length !== 1)
              throw new Error(`Expected 1 (${r}): ${JSON.stringify(vs)}`);
          }),
      ),
    0,
  );
}
