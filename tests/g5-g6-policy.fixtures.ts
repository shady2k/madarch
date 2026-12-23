import { checkG5Integrity } from "../gates/g5.ts";
import { runG6 } from "../gates/g6.ts";
import * as H from "./harness.ts";

const ml = (n: number): string =>
  Array.from({ length: n }, (_, i) => `export const v${String(i)} = ${String(i)};`).join("\n") + "\n";
const sql = (n: number): string => Array.from({ length: n }, (_, i) => `-- q${String(i)}`).join("\n") + "\n";
const pkgJson = (n: number): string => (n <= 1 ? "{}\n" : `{\n${"\n".repeat(n - 2)}}\n`);
const dep = (o: Record<string, string>): string => JSON.stringify({ dependencies: o });
const g6Pair = (
  ok: Record<string, string>,
  bad: Record<string, string>,
  rule: string,
  file: string,
  warn = false,
): number =>
  H.runPair(
    () => H.withTempDir(H.copyBase(ok), (d) => H.assertPass(runG6(d, null), `${rule} ok`)),
    () =>
      H.withTempDir(H.copyBase(bad), (d) =>
        warn
          ? H.assertWarn(runG6(d, null), rule, file, 1, `${rule} warn`)
          : H.assertRule(runG6(d, null), rule, file, 1, `${rule} bad`),
      ),
  );
function splitFiles(dir: string, total: number, lastExt = ".ts", pkgLines = 2): Record<string, string> {
  const out: Record<string, string> = { [`${dir}/package.json`]: pkgJson(pkgLines) };
  let rem = total - pkgLines;
  for (let i = 0; rem > 0; i += 1) {
    const chunk = Math.min(180, rem);
    rem -= chunk;
    const ext = rem === 0 ? lastExt : ".ts";
    out[`${dir}/src/f${String(i)}${ext}`] = ext === ".sql" ? sql(chunk) : ml(chunk);
  }
  return out;
}
function runPackageLimitPairs(): number {
  const pkgs: Array<[string, number, string]> = [
    ["packages/contracts/storage", 80, ".ts"],
    ["packages/contracts/graph", 180, ".ts"],
    ["packages/contracts/operations", 100, ".ts"],
    ["plugins/storage/postgres", 450, ".sql"],
    ["plugins/storage/graph", 305, ".ts"],
    ["plugins/data/graph", 390, ".ts"],
    ["plugins/data/graph-operations", 340, ".ts"],
    ["plugins/platform/operations", 400, ".ts"],
    ["plugins/platform/telemetry", 180, ".ts"],
    ["plugins/interface/cli", 300, ".ts"],
  ];
  const cs = "packages/contracts/storage";
  const n = pkgs.reduce(
    (a, [d, m, e]) => a + g6Pair(splitFiles(d, m, e), splitFiles(d, m + 1, e), "G6/package-total-lines", d, true),
    0,
  );
  const telemetry = "plugins/platform/telemetry/package.json";
  const sdk = { "@madarch/plugin-api": "workspace:*" };
  const npm = g6Pair(
    { [telemetry]: dep(sdk) },
    { [telemetry]: dep({ ...sdk, zod: "4.6.7" }) },
    "G6/dep-whitelist",
    telemetry,
  );
  const man = g6Pair(splitFiles(cs, 80, ".ts", 2), splitFiles(cs, 81, ".ts", 3), "G6/package-total-lines", cs, true);
  return (
    n +
    npm +
    man +
    g6Pair(
      { "plugins/storage/postgres/src/m.sql": sql(2) },
      { "plugins/storage/graph/src/m.sql": sql(2) },
      "G6/unsupported-format",
      "plugins/storage/graph/src/m.sql",
    )
  );
}
function runClosedDepPairs(): number {
  const [pgP, gsP, grP, gopP, opP, cliP, evP] = [
    "plugins/storage/postgres/package.json",
    "plugins/storage/graph/package.json",
    "plugins/data/graph/package.json",
    "plugins/data/graph-operations/package.json",
    "plugins/platform/operations/package.json",
    "plugins/interface/cli/package.json",
    "plugins/data/evil/package.json",
  ];
  const rootPkg = H.copyBase({})["package.json"] ?? "{}";
  const rows: Array<[string, string, string]> = [
    [pgP, dep({ "@madarch/contract-storage": "workspace:*" }), dep({ "@madarch/kernel": "workspace:*" })],
    [pgP, dep({ "@madarch/plugin-api": "workspace:*" }), dep({ "@madarch/plugin-api": "^0.1.0" })],
    [evP, dep({}), dep({ "@madarch/plugin-api": "workspace:*" })],
    [pgP, dep({ pg: "8.23.1" }), dep({ pg: "^8.23.1" })],
    [pgP, dep({ pg: "8.23.1" }), dep({ "drizzle-orm": "0.45.4" })],
    [
      gsP,
      dep({ "@madarch/contract-storage": "workspace:*", "@madarch/contract-graph": "workspace:*" }),
      dep({ pg: "8.23.1" }),
    ],
    [grP, dep({}), dep({ "drizzle-orm": "0.45.4" })],
    [gopP, dep({ zod: "4.6.7" }), dep({ pg: "8.23.1" })],
    [opP, dep({}), dep({ zod: "4.6.7" })],
    [cliP, dep({ "@madarch/contract-operations": "workspace:*" }), dep({ "@madarch/contract-storage": "workspace:*" })],
    [cliP, dep({}), dep({ zod: "4.6.7" })],
    [cliP, dep({ commander: "14.0.2" }), dep({ commander: "14.0.3" })],
    [cliP, dep({ commander: "14.0.2" }), dep({ commander: "^14.0.2" })],
    ["package.json", rootPkg, rootPkg.replace("9.39.2", "^9.39.2")],
  ];
  return rows.reduce(
    (n, [f, ok, bad]) => n + g6Pair({ [f]: `${ok}\n` }, { [f]: `${bad}\n` }, "G6/dep-whitelist", f),
    0,
  );
}
const numPaths = (o: Record<string, unknown>, pfx: string[] = []): string[][] =>
  Object.entries(o).flatMap(([k, v]) =>
    typeof v === "number"
      ? [[...pfx, k]]
      : v && typeof v === "object" && !Array.isArray(v)
        ? numPaths(v as Record<string, unknown>, [...pfx, k])
        : [],
  );
function patchNum(o: Record<string, unknown>, ks: string[], d: number): string {
  const c = structuredClone(o);
  let cur: Record<string, unknown> = c;
  for (const k of ks.slice(0, -1)) cur = cur[k] as Record<string, unknown>;
  const last = ks[ks.length - 1] ?? "";
  cur[last] = Math.max(0, (cur[last] as number) + d);
  return `${JSON.stringify(c, null, 2)}\n`;
}
function runG5PolicyPairs(): number {
  const L = "gates/limits.json";
  const base = H.copyBase({ "gates/g5.ts": "// b\n", "gates/policy.ts": "// p\n", "tests/run-fixtures.ts": "// f\n" });
  const lim = JSON.parse(base[L] ?? "{}") as Record<string, unknown>;
  const cases: Array<[Record<string, string>, string, string, Record<string, string>?]> = [
    [{ "gates/rogue.ts": "export const x = 1;\n" }, "G5/trust-contour", "gates/rogue.ts"],
    [{ "gates/policy.ts": "// tampered\n" }, "G5/trust-contour", "gates/policy.ts"],
    [{ ".github/workflows/extra.yml": "name: x\n" }, "G5/ci-weakened", ".github/workflows/extra.yml"],
    [
      { "tests/rogue.ts": "export const x = 1;\n" },
      "G5/fixture-weakened",
      "tests/rogue.ts",
      { "tests/ok.test.ts": "export const x = 1;\n" },
    ],
    [{ [L]: (base[L] ?? "").replace("pg@8.23.1", "pg@^8.23.1") }, "G5/limit-raised", L],
  ];
  let pairs = 0;
  H.withTempDir(base, (bd) => {
    for (const [ff, r, f, pf] of cases)
      pairs += H.runPair(
        () => H.withTempDir({ ...base, ...pf }, (h) => H.assertPass(checkG5Integrity(bd, h), `${r} pass`)),
        () => H.withTempDir({ ...base, ...ff }, (h) => H.assertRule(checkG5Integrity(bd, h), r, f, 1, `${r} fail`)),
      );
    for (const ks of numPaths(lim)) {
      const key = ks.join(".");
      pairs += H.runPair(
        () => H.withTempDir({ ...base, [L]: patchNum(lim, ks, -1) }, (h) => H.assertPass(checkG5Integrity(bd, h), key)),
        () =>
          H.withTempDir({ ...base, [L]: patchNum(lim, ks, 1) }, (h) => {
            const vs = checkG5Integrity(bd, h);
            if (!vs.some((v) => v.rule === "G5/limit-raised" && v.file === L && v.line === 1 && v.message === key))
              throw new Error(`Expected G5/limit-raised ${key}: ${JSON.stringify(vs)}`);
          }),
      );
    }
  });
  return pairs;
}
export const runG5G6PolicyFixtures = (): number => runPackageLimitPairs() + runClosedDepPairs() + runG5PolicyPairs();
