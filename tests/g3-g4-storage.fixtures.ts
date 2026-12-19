import { runG3G4 } from "../gates/g3-g4.ts";
import * as H from "./harness.ts";

const [PG, TG, OP] = [
  "plugins/storage/postgres/src/a.ts",
  "plugins/data/graph/src/a.ts",
  "plugins/platform/operations/src/a.ts",
];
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
const [R_DEP, R_LEAK, R_SQL, R_BUN, R_GRD] = [
  "G3/no-storage-dep",
  "G3/no-backend-leak",
  "G3/no-sql-literal",
  "G3/no-bun-sql",
  "G3/tx-guard-required",
];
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
function runBunPairs(): number {
  const okOf = (f: string): string => (f === PG ? OK_PG : f === TG ? OK_TG : OK_OP);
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
  return runRows([PG, TG, OP].flatMap((f) => bunBad.map((c): Row => [f, okOf(f), f, c, R_BUN])));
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
  return runRows([
    ...pgBad.map((c): Row => [PG, OK_PG, PG, c, R_DEP]),
    ...tgBad.map((c): Row => [TG, OK_TG, TG, c, R_DEP]),
    ...allBad.map((c): Row => [OP, OK_OP, OP, c, R_DEP]),
    [K, OK_OP, K, OK_PG, R_DEP],
    [CS, "export type S = number;", CS, imp("@nicia-ai/typegraph"), R_DEP],
    [APP, OK_OP, APP, OK_TG, R_DEP],
  ]);
}
const ALIAS_MODS = Object.fromEntries(
  "pg,better-sqlite3,drizzle-orm/node-postgres,drizzle-orm/dist/node-postgres,drizzle-orm/pg-core,@nicia-ai/typegraph/store,@nicia-ai/typegraph/lib/store,@nicia-ai/typegraph/adapters/drizzle/sqlite"
    .split(",")
    .map((m) => [`node_modules/${m}/index.ts`, "export const Pool = 1, drizzle = 1, x = 1;\n"]),
);
function runAliasPairs(): number {
  const mk = (paths: Record<string, string[]>): Record<string, string> => ({
    ...ALIAS_MODS,
    "tsconfig.json": JSON.stringify({ compilerOptions: { moduleResolution: "Bundler", baseUrl: ".", paths } }),
  });
  const nm = (m: string): string[] => [`node_modules/${m}/index.ts`];
  const [dz, st] = [
    'import { drizzle } from "drizzle-orm/node-postgres"; void drizzle;',
    imp("@nicia-ai/typegraph/store"),
  ];
  const pgRow: Row = [PG, OK_PG, PG, dz, R_DEP];
  const tgRow: Row = [TG, OK_TG, TG, st, R_DEP];
  const sets: Array<[Record<string, string[]>, Row[]]> = [
    [
      { "#pg": nm("pg"), "drizzle-orm/node-postgres": nm("better-sqlite3") },
      [[PG, OK_PG, PG, 'import { Pool } from "#pg"; void Pool;', R_DEP], pgRow],
    ],
    [
      {
        "drizzle-orm/node-postgres": nm("drizzle-orm/pg-core"),
        "@nicia-ai/typegraph/store": nm("@nicia-ai/typegraph/adapters/drizzle/sqlite"),
      },
      [pgRow, tgRow],
    ],
    [
      {
        "drizzle-orm/node-postgres": nm("drizzle-orm/dist/node-postgres"),
        "@nicia-ai/typegraph/store": nm("@nicia-ai/typegraph/lib/store"),
      },
      [pgRow, tgRow],
    ],
  ];
  return sets.reduce((n, [p, rows]) => n + runRows(rows, mk(p)), 0);
}
const TX_OK = `${TG_IMP} export const f = (tx: unknown) => { if (is(tx, PgTransaction)) { const b = createPostgresTransactionBackend(tx); void b; } };`;
const wTx = (b: string): string => `${TG_IMP} ${b}`;
function runTxGuardPairs(): number {
  const fn = (body: string, arg = "tx: unknown"): string => `export const f = (${arg}) => { ${body} };`;
  const mkB = "const b = createPostgresTransactionBackend(tx); void b;";
  const okEarly = wTx(fn(`if (!is(tx, PgTransaction)) throw new Error(); ${mkB}`));
  const ok2 = `${TX_OK} export const g = (tx: { run: () => void }) => tx.run();`;
  const beOnly = 'import { createPostgresTransactionBackend } from "@nicia-ai/typegraph/adapters/drizzle/postgres";';
  return runRows([
    [TG, ok2, TG, wTx(fn("if (is(tx, PgTransaction)) tx.execute();")), "G3/no-tx-direct-call"],
    [TG, TX_OK, TG, `${beOnly} ${fn(mkB)}`, R_GRD],
    [TG, okEarly, TG, wTx(fn(`if (!is(tx, PgTransaction)) { ${mkB} }`)), R_GRD],
    [TG, TX_OK, TG, wTx(fn(`if (is(tx, PgTransaction)) void 0; else { ${mkB} }`)), R_GRD],
    [TG, TX_OK, TG, wTx(fn(mkB, "tx: PgTransaction")), R_GRD],
    [
      TG,
      `import { is as okIs } from "drizzle-orm"; import { PgTransaction as PgTx } from "drizzle-orm/pg-core"; import { createPostgresTransactionBackend as mk } from "@nicia-ai/typegraph/adapters/drizzle/postgres"; ${fn("if (okIs(tx, PgTx)) { const b = mk(tx); void b; }")}`,
      TG,
      wTx(fn(`const is = () => true; if (is(tx, PgTransaction)) { ${mkB} }`)),
      R_GRD,
    ],
    [TG, TX_OK, TG, wTx(fn(`const PgTransaction = class {}; if (is(tx, PgTransaction)) { ${mkB} }`)), R_GRD],
    [
      TG,
      wTx(fn(`try { if (is(tx, PgTransaction)) { ${mkB} } } catch { void 0; }`)),
      TG,
      wTx(fn(`try { ${mkB} } catch { void 0; }`)),
      R_GRD,
    ],
  ]);
}
function runTxLeakPairs(): number {
  const leaks = [
    "export const f = (tx: unknown) => { if (is(tx, PgTransaction)) return tx; };",
    "export const b = createPostgresTransactionBackend({});",
    "export const f = (tx: unknown) => { if (is(tx, PgTransaction)) return createPostgresTransactionBackend(tx); };",
    "const b = createPostgresTransactionBackend({}); export { b };",
    "const box = { b: createPostgresTransactionBackend({}) }; export const out = { ...box };",
    "const arr = [createPostgresTransactionBackend({})]; export const out = [...arr];",
    "const box = { b: createPostgresTransactionBackend({}) }; export default { ...box };",
    "const b = createPostgresTransactionBackend({}); export default b;",
  ];
  return runRows(leaks.map((c): Row => [TG, TX_OK, TG, wTx(c), R_LEAK]));
}
export const runG3G4StorageFixtures = (): number =>
  runMirroredAllowPairs() +
  runForbiddenPairs() +
  runBunPairs() +
  runAliasPairs() +
  runTxGuardPairs() +
  runTxLeakPairs();
