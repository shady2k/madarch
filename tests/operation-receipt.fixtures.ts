import { runG1G2 } from "../gates/g1-g2.ts";
import { runG3G4 } from "../gates/g3-g4.ts";
import { runG6 } from "../gates/g6.ts";
import { POLICY_BY_DIR } from "../gates/policy.ts";
import { checkAiBoundary } from "../gates/ai-policy.ts";
import * as H from "./harness.ts";
import { runAsyncPair, runDepcruise, withAsyncTempDir } from "./tool-runners.ts";

const ENTRIES = [...POLICY_BY_DIR.values()].flatMap((p) => (p.entry ? [[p.name, p.entry] as const] : []));
const PATHS = Object.fromEntries(ENTRIES.map(([n, e]) => [n, [e]]));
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
};
const [OPI, SCI, ORI, APP] = [
  "plugins/platform/operations/src/internal.ts",
  "packages/operation-scope/src/internal.ts",
  "plugins/storage/operation-receipts/src/internal.ts",
  "apps/madarch/src/main.ts",
];
const [OR_ENTRY, SC_ENTRY, REC_ENTRY] = [
  "plugins/storage/operation-receipts/src/index.ts",
  "packages/operation-scope/src/index.ts",
  "packages/contracts/operation-receipt/src/index.ts",
];
const [CLI, ACP, AI] = [
  "plugins/interface/cli/src/internal.ts",
  "plugins/ai/acp/src/internal.ts",
  "plugins/platform/ai/src/internal.ts",
];
const IMP_REC_T =
  'import type { OperationReceipt } from "@madarch/contract-operation-receipt"; export type R = OperationReceipt;';
const IMP_REC_V = 'import { operationReceipts } from "@madarch/contract-operation-receipt"; void operationReceipts;';
const IMP_OP_T = 'import type { RunPrincipal } from "@madarch/contract-operations"; export type P = RunPrincipal;';
const IMP_OP_V = 'import { operations } from "@madarch/contract-operations"; void operations;';
const IMP_SC = 'import { canOp } from "@madarch/operation-scope"; void canOp;';
const IMP_OR =
  'import { createPostgresOperationReceipts } from "@madarch/plugin-operation-receipts"; void createPostgresOperationReceipts;';
const IMP_API_T = 'import type { Plugin } from "@madarch/plugin-api"; export type Pl = Plugin;';
type DepPair = [Record<string, string>, Record<string, string>, string, [string, string, string, string]];
const DEP_CASES: DepPair[] = [
  [
    { [OPI]: `${IMP_SC}\n${IMP_REC_V}` },
    { [OPI]: 'import "../../../../packages/operation-scope/src/index.ts";' },
    "plugins",
    ["G2/no-deep-import", "no-relative-cross-package", OPI, SC_ENTRY],
  ],
  [
    { [OPI]: IMP_REC_V },
    { [OPI]: 'import "../../../../packages/contracts/operation-receipt/src/index.ts";' },
    "plugins",
    ["G2/no-deep-import", "no-relative-cross-package", OPI, REC_ENTRY],
  ],
  [
    { [SCI]: `${IMP_OP_T}\n${IMP_REC_T}` },
    { [SCI]: IMP_OP_V },
    "packages",
    ["G1/contracts-type-only", "operation-scope-type-only", SCI, "packages/contracts/operations/src/index.ts"],
  ],
  [
    { [SCI]: IMP_REC_T },
    { [SCI]: IMP_REC_V },
    "packages",
    ["G1/contracts-type-only", "operation-scope-type-only", SCI, REC_ENTRY],
  ],
  [
    { [ORI]: `${IMP_API_T}\n${IMP_REC_V}` },
    { [CLI]: IMP_SC },
    "plugins",
    ["G1/package-boundary", "plugin-cli-boundary", CLI, SC_ENTRY],
  ],
  [
    { [APP]: `${IMP_OR}\n${IMP_REC_V}` },
    { [APP]: IMP_SC },
    "apps",
    ["G1/package-boundary", "apps-madarch-boundary", APP, SC_ENTRY],
  ],
  [
    { [APP]: IMP_OR },
    { [APP]: 'import "../../../plugins/storage/operation-receipts/src/index.ts";' },
    "apps",
    ["G2/no-deep-import", "no-relative-cross-package", APP, OR_ENTRY],
  ],
  [
    { [ACP]: "export const ok = 1;" },
    { [ACP]: IMP_REC_V },
    "plugins",
    ["G1/package-boundary", "plugin-ai-driver-boundary", ACP, REC_ENTRY],
  ],
  [
    { [AI]: "export const ok = 1;" },
    { [AI]: IMP_REC_V },
    "plugins",
    ["G1/package-boundary", "plugin-ai-platform-boundary", AI, REC_ENTRY],
  ],
  [
    { [ORI]: IMP_REC_V },
    { [ORI]: 'import "pg";', "plugins/storage/operation-receipts/node_modules/pg/index.js": "export const v = 1;\n" },
    "plugins",
    ["G1/external-dep", "no-storage-deps-pg", ORI, "plugins/storage/operation-receipts/node_modules/pg/index.js"],
  ],
  [
    { [ORI]: 'import { eventLog } from "@madarch/contract-event-log"; void eventLog;' },
    { [ORI]: 'import { storage } from "@madarch/contract-storage"; void storage;' },
    "plugins",
    ["G1/package-boundary", "plugin-operation-receipts-boundary", ORI, "packages/contracts/storage/src/index.ts"],
  ],
];
const runDepPair = ([ok, bad, dir, [gRule, dcRule, from, to]]: DepPair): Promise<number> =>
  runAsyncPair(
    () =>
      withAsyncTempDir(H.copyBase({ ...BASE_PKG, ...ok }), async (d) => {
        H.assertPass(runG1G2(d), `${gRule} pass`);
        H.assertDepcruisePass(await runDepcruise(dir, d), `${dcRule} pass`);
      }),
    () =>
      withAsyncTempDir(H.copyBase({ ...BASE_PKG, ...bad }), async (d) => {
        H.assertRule(runG1G2(d), gRule, from, 1, `${gRule} fail`);
        H.assertDepcruise(await runDepcruise(dir, d), dcRule, from, to);
      }),
  );
const ml = (n: number): string =>
  Array.from({ length: n }, (_, i) => `export const v${String(i)} = ${String(i)};`).join("\n") + "\n";
const split = (dir: string, total: number): Record<string, string> => {
  const out: Record<string, string> = { [`${dir}/package.json`]: "{\n}\n" };
  let rem = total - 2;
  for (let i = 0; rem > 0; i += 1) {
    const c = Math.min(180, rem);
    rem -= c;
    out[`${dir}/src/f${String(i)}.ts`] = ml(c);
  }
  return out;
};
const runG6Pairs = (): number =>
  (
    [
      ["packages/contracts/operation-receipt", 60],
      ["packages/operation-scope", 180],
      ["plugins/storage/operation-receipts", 65],
    ] as const
  ).reduce(
    (n, [dir, max]) =>
      n +
      H.runPair(
        () => H.withTempDir(H.copyBase(split(dir, max)), (d) => H.assertPass(runG6(d, null), `${dir} max ok`)),
        () =>
          H.withTempDir(H.copyBase(split(dir, max + 1)), (d) =>
            H.assertWarn(runG6(d, null), "G6/package-total-lines", dir, 1, `${dir} max warn`),
          ),
      ),
    0,
  );
const pair = (
  ok: Record<string, string>,
  bad: Record<string, string>,
  run: (d: string) => ReturnType<typeof runG1G2>,
  rule: string,
  file: string,
) =>
  H.runPair(
    () => H.withTempDir(H.copyBase({ ...BASE_PKG, ...ok }), (d) => H.assertPass(run(d), `${rule} ok`)),
    () => H.withTempDir(H.copyBase({ ...BASE_PKG, ...bad }), (d) => H.assertRule(run(d), rule, file, 1, `${rule} bad`)),
  );
const runExtraPairs = (): number =>
  pair(
    { [OR_ENTRY]: "export function createPostgresOperationReceipts() { return {}; }\n" },
    { [OR_ENTRY]: "export function createPostgresOperationReceipts() { return {}; } export const extra = 1;\n" },
    runG1G2,
    "G2/public-surface",
    OR_ENTRY,
  ) +
  pair(
    { [ORI]: "export const ok = 1;\n" },
    { [ORI]: "export const q = 'SELECT id FROM madarch_events';\n" },
    runG3G4,
    "G3/no-sql-literal",
    ORI,
  ) +
  pair({ [ORI]: "export const ok = 1;\n" }, { [ORI]: 'import "pg";\n' }, runG3G4, "G3/no-storage-dep", ORI) +
  pair(
    { [ACP]: "export const ok = 1;\n" },
    { [ACP]: `${IMP_REC_V}\n` },
    (d) => checkAiBoundary(d, [ACP]),
    "G1/acp-operations-only",
    ACP,
  );
export async function runOperationReceiptFixtures(): Promise<number> {
  let total = 0;
  for (const c of DEP_CASES) total += await runDepPair(c);
  return total + runG6Pairs() + runExtraPairs();
}
