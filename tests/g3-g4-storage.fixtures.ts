import { runG3G4 } from "../gates/g3-g4.ts";
import * as H from "./harness.ts";

const [PG, TG, OP] = ["plugins/postgres/src/a.ts", "plugins/typegraph/src/a.ts", "plugins/operations/src/a.ts"];
const [K, CS, APP] = [
  "packages/kernel/src/health.ts",
  "packages/contracts/storage/src/index.ts",
  "apps/madarch/src/main.ts",
];
const TG_OK = ["", "/schema", "/provenance", "/store", "/query", "/interchange", "/adapters/drizzle/postgres"];
const TG_IMP =
  'import { is } from "drizzle-orm"; import { PgTransaction } from "drizzle-orm/pg-core"; import { createPostgresTransactionBackend } from "@nicia-ai/typegraph/adapters/drizzle/postgres";';
const [OK_PG, OK_TG, OK_OP] = [
  'import { Pool } from "pg"; void Pool;',
  'import { is } from "drizzle-orm"; void is;',
  "export const x = 1;",
];
const imp = (s: string): string => `import { x } from "${s}"; void x;`;
const [R_DEP, R_LEAK, R_SQL, R_BUN] = ["G3/no-storage-dep", "G3/no-backend-leak", "G3/no-sql-literal", "G3/no-bun-sql"];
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
  const dzPg = 'import { drizzle } from "drizzle-orm/node-postgres"; void drizzle;';
  const pgTx = 'import { PgTransaction } from "drizzle-orm/pg-core"; void PgTransaction;';
  const [sel, del] = ['export const q = "SELECT id FROM items";', 'export const q = "DELETE FROM items";'];
  return runRows([
    [PG, OK_PG, TG, OK_PG, R_DEP],
    [PG, dzPg, OP, dzPg, R_DEP],
    [PG, sel, TG, sel, R_SQL],
    [PG, del, OP, del, R_SQL],
    ...TG_OK.map((s): Row => [TG, imp(`@nicia-ai/typegraph${s}`), PG, imp(`@nicia-ai/typegraph${s}`), R_DEP]),
    [TG, OK_TG, PG, OK_TG, R_DEP],
    [TG, pgTx, PG, pgTx, R_DEP],
  ]);
}
function runForbiddenPairs(): number {
  const drvs = "postgres,sqlite,better-sqlite3,bun:sqlite,node:sqlite".split(",").map(imp);
  const sq = imp("@nicia-ai/typegraph/adapters/drizzle/sqlite");
  const pgBad = [
    'import { is } from "drizzle-orm";',
    'import { pgTable } from "drizzle-orm/pg-core";',
    imp("@nicia-ai/typegraph"),
    sq,
    ...drvs,
    'export { Pool } from "pg";',
  ];
  const tgBad = [
    sq,
    'import { sql } from "drizzle-orm";',
    'import { is, sql } from "drizzle-orm";',
    'import * as d from "drizzle-orm";',
    'import { pgTable } from "drizzle-orm/pg-core";',
    'import { PgTransaction, pgTable } from "drizzle-orm/pg-core";',
    'import { drizzle } from "drizzle-orm/node-postgres";',
    ...drvs,
    'export { createStore } from "@nicia-ai/typegraph/store";',
  ];
  const allBad = [...new Set([...pgBad, ...tgBad])];
  const bunBad = [
    "export const b = Bun.SQL;",
    'export const b = Bun["SQL"];',
    "const { SQL } = Bun; void SQL;",
    "let sql: unknown; ({ sql } = Bun); void sql;",
  ];
  const okOf = (f: string): string => (f === PG ? OK_PG : f === TG ? OK_TG : OK_OP);
  return runRows([
    ...pgBad.map((c): Row => [PG, OK_PG, PG, c, R_DEP]),
    ...tgBad.map((c): Row => [TG, OK_TG, TG, c, R_DEP]),
    ...allBad.map((c): Row => [OP, OK_OP, OP, c, R_DEP]),
    ...[PG, TG, OP].flatMap((f) => bunBad.map((c): Row => [f, okOf(f), f, c, R_BUN])),
    [K, OK_OP, K, OK_PG, R_DEP],
    [CS, "export type S = number;", CS, imp("@nicia-ai/typegraph"), R_DEP],
    [APP, OK_OP, APP, OK_TG, R_DEP],
  ]);
}
function runAliasPairs(): number {
  const mods = Object.fromEntries(
    "pg,better-sqlite3,drizzle-orm/node-postgres,drizzle-orm/pg-core,@nicia-ai/typegraph/store,@nicia-ai/typegraph/adapters/drizzle/sqlite"
      .split(",")
      .map((m) => [`node_modules/${m}/index.ts`, "export const Pool = 1, drizzle = 1, x = 1;\n"]),
  );
  const mk = (paths: Record<string, string[]>): Record<string, string> => ({
    ...mods,
    "tsconfig.json": JSON.stringify({ compilerOptions: { moduleResolution: "Bundler", baseUrl: ".", paths } }),
  });
  const dz = 'import { drizzle } from "drizzle-orm/node-postgres"; void drizzle;';
  const p1 = {
    "#pg": ["node_modules/pg/index.ts"],
    "drizzle-orm/node-postgres": ["node_modules/better-sqlite3/index.ts"],
  };
  const p2 = {
    "drizzle-orm/node-postgres": ["node_modules/drizzle-orm/pg-core/index.ts"],
    "@nicia-ai/typegraph/store": ["node_modules/@nicia-ai/typegraph/adapters/drizzle/sqlite/index.ts"],
  };
  return (
    runRows(
      [
        [PG, OK_PG, PG, 'import { Pool } from "#pg"; void Pool;', R_DEP],
        [PG, OK_PG, PG, dz, R_DEP],
      ],
      mk(p1),
    ) +
    runRows(
      [
        [PG, OK_PG, PG, dz, R_DEP],
        [TG, OK_TG, TG, imp("@nicia-ai/typegraph/store"), R_DEP],
      ],
      mk(p2),
    )
  );
}
function runTxPairs(): number {
  const ok = `${TG_IMP} export const f = (tx: unknown) => { if (is(tx, PgTransaction)) { const b = createPostgresTransactionBackend(tx); void b; } };`;
  const ok2 = `${ok} export const g = (tx: { run: () => void }) => tx.run();`;
  const w = (b: string): string => `${TG_IMP} ${b}`;
  return runRows([
    [
      TG,
      ok2,
      TG,
      w("export const f = (tx: unknown) => { if (is(tx, PgTransaction)) tx.execute(); };"),
      "G3/no-tx-direct-call",
    ],
    [TG, ok, TG, w("export const f = (tx: unknown) => { if (is(tx, PgTransaction)) return tx; };"), R_LEAK],
    [TG, ok, TG, w("export const b = createPostgresTransactionBackend({});"), R_LEAK],
    [
      TG,
      ok,
      TG,
      w(
        "export const f = (tx: unknown) => { if (is(tx, PgTransaction)) return createPostgresTransactionBackend(tx); };",
      ),
      R_LEAK,
    ],
    [TG, ok, TG, w("const b = createPostgresTransactionBackend({}); export { b };"), R_LEAK],
  ]);
}
export const runG3G4StorageFixtures = (): number =>
  runMirroredAllowPairs() + runForbiddenPairs() + runAliasPairs() + runTxPairs();
