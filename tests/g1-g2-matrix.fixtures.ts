import { runOperationReceiptFixtures } from "./operation-receipt.fixtures.ts";
import { runG1G2 } from "../gates/g1-g2.ts";
import { POLICY_BY_DIR } from "../gates/policy.ts";
import * as H from "./harness.ts";
import { runAsyncPair, runDepcruise, withAsyncTempDir } from "./tool-runners.ts";
const [ST, GR] = ["packages/contracts/storage/src/index.ts", "packages/contracts/graph/src/index.ts"];
const [SEC, STP] = ["packages/contracts/storage/src/secret.ts", "packages/contracts/storage/package.json"];
const [PG, GS, GSI, GM, GMI, G, GOP] = [
  "plugins/storage/postgres/src/internal.ts",
  "plugins/storage/graph/src/internal.ts",
  "plugins/storage/graph/src/index.ts",
  "plugins/storage/graph-memory/src/internal.ts",
  "plugins/storage/graph-memory/src/index.ts",
  "plugins/data/graph/src/internal.ts",
  "plugins/data/graph-operations/src/internal.ts",
];
const [OP, OPI, PGI] = [
  "plugins/platform/operations/src/internal.ts",
  "plugins/platform/operations/src/index.ts",
  "plugins/storage/postgres/src/index.ts",
];
const [CLI, CLII] = ["plugins/interface/cli/src/internal.ts", "plugins/interface/cli/src/index.ts"];
const [RR, RRI] = ["plugins/renderer/registry/src/internal.ts", "plugins/renderer/registry/src/index.ts"];
const [APP, API, PGP] = [
  "apps/madarch/src/main.ts",
  "packages/plugin-api/src/index.ts",
  "plugins/storage/postgres/package.json",
];
const [KC, KH] = ["packages/kernel/src/composition.ts", "packages/kernel/src/health.ts"];
const ENTRIES = [...POLICY_BY_DIR.values()].flatMap((p) => (p.entry ? [[p.name, p.entry] as const] : []));
const EX_P = { "@madarch/evil": [PGI], "#st-entry": [ST], "#st-secret": [SEC] };
const PATHS = { ...Object.fromEntries(ENTRIES.map(([n, e]) => [n, [e]])), ...EX_P };
const BASE_PKG: Record<string, string> = {
  "tsconfig.json": JSON.stringify({
    compilerOptions: { moduleResolution: "Bundler", baseUrl: ".", paths: PATHS, types: [], noLib: true },
  }),
  ...Object.fromEntries(
    ENTRIES.filter(([, e]) => !e.startsWith("apps/") && !e.startsWith("plugins/fill/")).map(([, e]) => [
      e,
      "export {};\n",
    ]),
  ),
  [SEC]: "export type Secret = string;\n",
  "packages/plugin-api/src/internal.ts": "export type Internal = string;\n",
};
const IST = 'import type { Storage } from "@madarch/contract-storage"; export type T = Storage;';
const IGR = 'import type { Graph } from "@madarch/contract-graph"; export type T = Graph;';
const IOP = 'import type { Operations } from "@madarch/contract-operations"; export type T = Operations;';
const IOPS = 'import { createOperations } from "@madarch/plugin-operations"; void createOperations;';
const ICLI = 'import { createCli } from "@madarch/plugin-cli"; void createCli;';
const IPG = 'import { createPostgres } from "@madarch/plugin-postgres"; void createPostgres;';
const IGS =
  'import { createPostgresGraphStorage } from "@madarch/plugin-graph-storage"; void createPostgresGraphStorage;';
const IGM = 'import { createMemoryGraphStorage } from "@madarch/plugin-graph-memory"; void createMemoryGraphStorage;';
const IRR =
  'import { createRendererRegistryPlugin } from "@madarch/plugin-renderer-registry"; void createRendererRegistryPlugin;';
const IK = 'import { createKernel } from "@madarch/kernel"; void createKernel;';
const TAPI = 'import type { ServiceToken } from "@madarch/plugin-api"; export type Storage = ServiceToken<string>;';
const VAPI = 'import { Plugin } from "@madarch/plugin-api"; export type Storage = Plugin;';
const EAPI = 'import { type ServiceToken } from "@madarch/plugin-api"; export type Storage = ServiceToken<string>;';
const RT_OK = 'export type { ServiceToken as Storage } from "@madarch/plugin-api";';
const RT_BAD = 'export { type ServiceToken as Storage } from "@madarch/plugin-api";';
const ABAD = 'import type { Kernel } from "@madarch/kernel"; export type Disposable = () => Kernel;';
const D_OK = "export const { createPostgres } = { createPostgres: 1 };";
const D_BAD =
  "export const { createPostgres, createPostgresTestOnly } = { createPostgres: 1, createPostgresTestOnly: 2 };";
const PGM = '"name":"@madarch/plugin-postgres","exports":{".":"./src/index.ts"}';
const STM = '"name":"@madarch/contract-storage","exports":{".":"./src/index.ts"}';
const DOK = `{${PGM},"dependencies":{"@madarch/contract-storage":"workspace:*","pg":"8.23.1"}}`;
const DBAD = `{${PGM},"dependencies":{"@madarch/contract-storage":"workspace:*","pg":"^8.23.1"}}`;
const [CT, PB, PS] = ["G1/contracts-type-only", "G1/package-boundary", "G2/public-surface"];
const [ED, ND, UP] = ["G1/external-dep", "G2/no-deep-import", "G1/unknown-package"];
const TELEMETRY = "plugins/platform/telemetry/src/index.ts";
const TI =
  'import type { Plugin } from "@madarch/plugin-api"; export const createTelemetry: Plugin | undefined = undefined;';
const TV = TI.replace("import type", "import");
const UI_RUNTIME = "packages/contracts/ui/src/runtime.ts";
const REACT_TYPE = 'import type { ReactElement } from "react"; export type Element = ReactElement;';
const MATRIX: Array<[string, string, string, string, string]> = [
  [UI_RUNTIME, REACT_TYPE, UI_RUNTIME, REACT_TYPE.replace("import type", "import"), ED],
  [UI_RUNTIME, REACT_TYPE, "packages/contracts/ui/src/components.ts", REACT_TYPE, ED],
  [UI_RUNTIME, REACT_TYPE, "packages/contracts/graph/src/types.ts", REACT_TYPE, ED],
  [TELEMETRY, TI, TELEMETRY, TV, CT],
  [TELEMETRY, TI, TELEMETRY, IK, PB],
  [TELEMETRY, TI, TELEMETRY, IOPS, PB],
  [TELEMETRY, TI, TELEMETRY, TI + " export const extra = 1;", PS],
  [ST, TAPI, ST, VAPI, CT],
  [ST, TAPI, ST, EAPI, CT],
  [ST, RT_OK, ST, RT_BAD, CT],
  [G, IGR, G, IST, PB],
  [G, IGR, G, IPG, PB],
  [GOP, IOP, GOP, IST, PB],
  [OP, IOP, OP, IST, PB],
  [CLI, IOP, CLI, IST, PB],
  [CLI, IOP, CLI, IOPS, PB],
  [CLII, "export function createCli(): void {}", CLII, "export function createCliForTest(): void {}", PS],
  [API, "export type Disposable = () => void;", API, ABAD, PB],
  [APP, IK, APP, "export const leaked = 1;", PS],
  [PGI, "export function createPostgres(): void {}", PGI, "export function createPostgresForTest(): void {}", PS],
  [PGI, D_OK, PGI, D_BAD, PS],
  [
    GSI,
    "export function createPostgresGraphStorage(): void {}",
    GSI,
    "export function createPostgresGraphStorageForTest(): void {}",
    PS,
  ],
  [
    GMI,
    "export function createMemoryGraphStorage(): void {}",
    GMI,
    "export function createMemoryGraphStorageForTest(): void {}",
    PS,
  ],
  [GM, IGR, GM, IST, PB],
  [APP, IGM, APP, IGR, PB],
  [
    RRI,
    "export function createRendererRegistryPlugin(): void {}",
    RRI,
    "export function createRendererRegistry(): void {}",
    PS,
  ],
  [RR, 'import type { Renderer } from "@madarch/contract-renderer"; export type T = Renderer;', RR, IST, PB],
  [APP, IRR, APP, IST, PB],
  [GS, IST, PG, IGR, PB],
  [GS, IGR, GS, IPG, PB],
  [GS, IST, GS, 'import "pg";', ED],
  [GS, IST, GS, 'import "zod";', ED],
  [APP, IGS, APP, IST, PB],
  [GR, "export type Graph = string;", GR, "export type Extra = string;", PS],
  [PG, 'import "pg";', PG, 'import "constructor";', ED],
  [GOP, 'import "zod";', G, 'import "zod";', ED],
  [G, "export const ok = 1;", G, 'import "@nicia-ai/typegraph";', ED],
  [KC, 'import "@deepseek-ai/cordis";', KH, 'import "@deepseek-ai/cordis";', ED],
  [APP, IK, APP, 'import "zod";', ED],
  [PG, "export const ok = 1;", PG, 'export const x = require("pg");', "G1/no-dynamic-import"],
  [PG, IST, PG, 'import type { Storage } from "#st-entry"; export type T = Storage;', ND],
  [APP, IPG, APP, 'import { createPostgres } from "@madarch/evil"; void createPostgres;', UP],
  [PG, "export const ok = 1;", "plugins/data/evil/src/index.ts", "export const ok = 1;", UP],
  [PGP, `{${PGM}}`, PGP, '{"name":"@madarch/plugin-postgres","exports":{"./*":"./src/*.ts"}}', "G2/closed-exports"],
  [PGP, `{${PGM}}`, PGP, '{"name":"@madarch/plugin-postgres","exports":{".":"./src/other.ts"}}', "G2/closed-exports"],
  [STP, `{${STM}}`, STP, '{"name":"@madarch/storage","exports":{".":"./src/index.ts"}}', "G2/package-name"],
  [PGP, DOK, PGP, DBAD, "G1/package-deps"],
];
type DepCase = [Record<string, string>, Record<string, string>, string, [string, string, string, string]];
const nm = (p: string, d: string): Record<string, string> => ({
  [`${p}/node_modules/${d}/index.js`]: "export const v = 1;\n",
  [`${p}/src/internal.ts`]: `import { v } from "${d}"; export const x = v;\n`,
});
const nmCase = (op: string, od: string, bp: string, bd: string, dc: string): DepCase => [
  nm(op, od),
  nm(bp, bd),
  "plugins",
  [ED, dc, `${bp}/src/internal.ts`, `${bp}/node_modules/${bd}/index.js`],
];
const REL_PG =
  'import { createPostgres } from "../../../plugins/storage/postgres/src/index.ts"; void createPostgres;\n';
const SEC_IMP = 'import type { Secret } from "#st-secret"; export type T = Secret;\n';
const RE_ST = 'export type { Storage } from "@madarch/contract-storage";\n';
const RE_GR = 'export type { Graph } from "@madarch/contract-graph";\n';
const DEP_CASES: DepCase[] = [
  [
    { "apps/madarch/src/telemetry.ts": 'import "node:fs";' },
    { [APP]: 'import "node:fs";' },
    "apps",
    [ED, "app-fs-telemetry-only", APP, "fs"],
  ],
  [{ [TELEMETRY]: TI }, { [TELEMETRY]: TV }, "plugins", [CT, "plugin-telemetry-sdk-type-only", TELEMETRY, API]],
  [
    { [TELEMETRY]: TI },
    { [TELEMETRY]: IK },
    "plugins",
    [PB, "plugin-telemetry-boundary", TELEMETRY, "packages/kernel/src/bootstrap.ts"],
  ],
  [{ [TELEMETRY]: TI }, { [TELEMETRY]: IOPS }, "plugins", [PB, "plugin-telemetry-boundary", TELEMETRY, OPI]],
  [
    { [APP]: 'import "@madarch/plugin-telemetry";' },
    { [APP]: 'import "../../../plugins/platform/telemetry/src/index.ts";' },
    "apps",
    [ND, "no-relative-cross-package", APP, TELEMETRY],
  ],
  [{ [PG]: `${IST}\n` }, { [PG]: SEC_IMP }, "plugins", [ND, "plugin-postgres-boundary", PG, SEC]],
  [{ [PG]: RE_ST }, { [PG]: RE_GR }, "plugins", [PB, "plugin-postgres-boundary", PG, GR]],
  [
    { [TELEMETRY]: TI },
    {
      [TELEMETRY]:
        'import type { Internal } from "../../../../packages/plugin-api/src/internal.ts"; export type { Internal };',
    },
    "plugins",
    [ND, "plugin-telemetry-boundary", TELEMETRY, "packages/plugin-api/src/internal.ts"],
  ],
  [{ [APP]: `${IPG}\n` }, { [APP]: `${IST}\n` }, "apps", [PB, "apps-madarch-boundary", APP, ST]],
  [{ [APP]: `${IPG}\n` }, { [APP]: REL_PG }, "apps", [ND, "no-relative-cross-package", APP, PGI]],
  nmCase("plugins/storage/postgres", "pg", "plugins/platform/operations", "pg", "no-storage-deps-pg"),
  nmCase("plugins/storage/postgres", "pg", "plugins/storage/postgres", "postgres", "plugin-postgres-boundary"),
  nmCase("plugins/storage/postgres", "pg", "plugins/storage/postgres", "drizzle-orm", "no-storage-deps-drizzle"),
  nmCase("plugins/storage/postgres", "pg", "plugins/storage/graph", "drizzle-orm", "no-storage-deps-drizzle"),
  nmCase("plugins/storage/postgres", "pg", "plugins/storage/graph", "pg", "no-storage-deps-pg"),
  [{ [GS]: `${IST}\n` }, { [GS]: SEC_IMP }, "plugins", [ND, "plugin-graph-storage-boundary", GS, SEC]],
  [{ [APP]: `${IGS}\n` }, { [APP]: `${IGR}\n` }, "apps", [PB, "apps-madarch-boundary", APP, GR]],
  nmCase("plugins/data/graph-operations", "zod", "plugins/data/graph", "zod", "plugin-graph-boundary"),
  [{ [CLI]: `${IOP}\n` }, { [CLI]: `${IST}\n` }, "plugins", [PB, "plugin-cli-boundary", CLI, ST]],
  [{ [CLI]: `${IOP}\n` }, { [CLI]: `${IOPS}\n` }, "plugins", [PB, "plugins-isolated", CLI, OPI]],
  nmCase("plugins/storage/postgres", "pg", "plugins/interface/cli", "pg", "no-storage-deps-pg"),
  nmCase(
    "plugins/interface/cli",
    "commander",
    "plugins/platform/operations",
    "commander",
    "plugin-operations-boundary",
  ),
  [{ [APP]: `${ICLI}\n` }, { [APP]: `${IST}\n` }, "apps", [PB, "apps-madarch-boundary", APP, ST]],
];
async function depPair([pf, ff, dir, [gRule, dcRule, from, to]]: DepCase): Promise<number> {
  return runAsyncPair(
    () =>
      withAsyncTempDir(H.copyBase({ ...BASE_PKG, ...pf }), async (d) => {
        H.assertPass(runG1G2(d), `${gRule} pass`);
        H.assertDepcruisePass(await runDepcruise(dir, d), `${dcRule} pass`);
      }),
    () =>
      withAsyncTempDir(H.copyBase({ ...BASE_PKG, ...ff }), async (d) => {
        H.assertRule(runG1G2(d), gRule, from, 1, `${gRule} fail`);
        H.assertDepcruise(await runDepcruise(dir, d), dcRule, from, to);
      }),
  );
}
const matPair = ([pf, pc, ff, fc, r]: [string, string, string, string, string]): number =>
  H.runPair(
    () => H.withTempDir(H.copyBase({ ...BASE_PKG, [pf]: `${pc}\n` }), (d) => H.assertPass(runG1G2(d), `${r} pass`)),
    () => H.withTempDir(H.copyBase({ ...BASE_PKG, [ff]: `${fc}\n` }), (d) => H.assertRule(runG1G2(d), r, ff, 1, r)),
  );
export async function runMatrixFixtures(): Promise<number> {
  let total = MATRIX.reduce((n, r) => n + matPair(r), 0);
  for (const c of DEP_CASES) total += await depPair(c);
  return total + (await runOperationReceiptFixtures());
}
