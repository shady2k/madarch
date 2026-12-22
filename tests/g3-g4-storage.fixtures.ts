import { runG3G4 } from "../gates/g3-g4.ts";
import * as H from "./harness.ts";

const [GS, GSS] = ["plugins/storage/graph/src/index.ts", "plugins/storage/graph/src/statements.ts"];
const [PG, GR, GOP, OP] = [
  "plugins/storage/postgres/src/storage.ts",
  "plugins/data/graph/src/a.ts",
  "plugins/data/graph-operations/src/a.ts",
  "plugins/platform/operations/src/a.ts",
];
const [K, CS, APP] = [
  "packages/kernel/src/health.ts",
  "packages/contracts/storage/src/index.ts",
  "apps/madarch/src/main.ts",
];
const [OK_PG, OK_OP] = ['import { Pool } from "pg"; void Pool;', "export const x = 1;"];
const imp = (s: string): string => `import { x } from "${s}"; void x;`;
const [R_DEP, R_SQL, R_BUN] = ["G3/no-storage-dep", "G3/no-sql-literal", "G3/no-bun-sql"];
type Row = [string, string, string, string, string];

function runRows(rows: Row[], ex: Record<string, string> = {}): number {
  return rows.reduce(
    (n, [pf, pc, ff, fc, r]) =>
      n +
      H.runPair(
        () => H.withTempDir(H.copyBase({ ...ex, [pf]: `${pc}\n` }), (d) => H.assertPass(runG3G4(d), `${r} pass`)),
        () =>
          H.withTempDir(H.copyBase({ ...ex, [ff]: `${fc}\n` }), (d) => {
            const vs = runG3G4(d);
            H.assertRule(vs, r, ff, 1, `${r} fail`);
            if (vs.filter((v) => v.rule === r).length !== 1)
              throw new Error(`Expected 1 (${r}): ${JSON.stringify(vs)}`);
          }),
      ),
    0,
  );
}
function runMirroredAllowPairs(): number {
  const [sel, del] = ['export const q = "SELECT id FROM items";', 'export const q = "DELETE FROM items";'];
  return runRows([
    [PG, OK_PG, GR, OK_PG, R_DEP],
    [PG, OK_PG, GS, OK_PG, R_DEP],
    [PG, OK_PG, GOP, OK_PG, R_DEP],
    [PG, sel, GR, sel, R_SQL],
    [PG, del, OP, del, R_SQL],
    [GSS, sel, GS, sel, R_SQL],
    [GSS, del, GS, del, R_SQL],
  ]);
}
function runBunPairs(): number {
  const okOf = (f: string): string => (f === PG ? OK_PG : OK_OP);
  const bunBad = [
    "export const b = Bun.SQL;",
    "export const b = (Bun).SQL;",
    'export const b = Bun["SQL"];',
    'export const b = (Bun)["SQL"];',
    "const { SQL } = Bun; void SQL;",
    "const { SQL } = (Bun); void SQL;",
    "let sql: unknown; ({ sql } = Bun); void sql;",
    "let sql: unknown; ({ sql } = (Bun)); void sql;",
  ];
  return runRows([PG, GS, GR, OP].flatMap((f) => bunBad.map((c): Row => [f, okOf(f), f, c, R_BUN])));
}
function runForbiddenPairs(): number {
  const drvs = "postgres,sqlite,better-sqlite3,bun:sqlite,node:sqlite".split(",").map(imp);
  const bad = [
    'import { is } from "drizzle-orm";',
    'import { drizzle } from "drizzle-orm/node-postgres"; void drizzle;',
    'import { PgTransaction } from "drizzle-orm/pg-core";',
    imp("@nicia-ai/typegraph"),
    imp("@nicia-ai/typegraph/adapters/drizzle/sqlite"),
    ...drvs,
    'export { Pool } from "pg";',
  ];
  return runRows([
    ...bad.map((c): Row => [PG, OK_PG, PG, c, R_DEP]),
    ...bad.map((c): Row => [GS, OK_OP, GS, c, R_DEP]),
    ...bad.map((c): Row => [GR, OK_OP, GR, c, R_DEP]),
    ...bad.map((c): Row => [GOP, OK_OP, GOP, c, R_DEP]),
    ...bad.map((c): Row => [OP, OK_OP, OP, c, R_DEP]),
    [K, OK_OP, K, OK_PG, R_DEP],
    [CS, "export type S = number;", CS, imp("@nicia-ai/typegraph"), R_DEP],
    [APP, OK_OP, APP, imp("drizzle-orm"), R_DEP],
  ]);
}
const ALIAS_MODS = Object.fromEntries(
  "pg,better-sqlite3,drizzle-orm/node-postgres,drizzle-orm/dist/node-postgres,drizzle-orm/pg-core"
    .split(",")
    .map((m) => [`node_modules/${m}/index.ts`, "export const Pool = 1, drizzle = 1, x = 1;\n"]),
);
function runAliasPairs(): number {
  const mk = (paths: Record<string, string[]>): Record<string, string> => ({
    ...ALIAS_MODS,
    "tsconfig.json": JSON.stringify({ compilerOptions: { moduleResolution: "Bundler", baseUrl: ".", paths } }),
  });
  const nm = (m: string): string[] => [`node_modules/${m}/index.ts`];
  const dz = 'import { drizzle } from "drizzle-orm/node-postgres"; void drizzle;';
  const pgRow: Row = [PG, OK_PG, PG, dz, R_DEP];
  const sets: Array<[Record<string, string[]>, Row[]]> = [
    [
      { "#pg": nm("pg"), "drizzle-orm/node-postgres": nm("better-sqlite3") },
      [[PG, OK_PG, PG, 'import { Pool } from "#pg"; void Pool;', R_DEP], pgRow],
    ],
    [{ "drizzle-orm/node-postgres": nm("drizzle-orm/pg-core") }, [pgRow]],
    [{ "drizzle-orm/node-postgres": nm("drizzle-orm/dist/node-postgres") }, [pgRow]],
  ];
  return sets.reduce((n, [p, rows]) => n + runRows(rows, mk(p)), 0);
}
export const runG3G4StorageFixtures = (): number =>
  runMirroredAllowPairs() + runForbiddenPairs() + runBunPairs() + runAliasPairs();
