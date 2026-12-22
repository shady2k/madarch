import { runG1G2 } from "../gates/g1-g2.ts";
import { runG3G4 } from "../gates/g3-g4.ts";
import { checkOwnerBoundary } from "../gates/owner-boundary.ts";
import { assertPass, assertRule, withTempDir } from "./harness.ts";

const local = "plugins/auth/local/src/index.ts";
const owner = "plugins/storage/auth/src/index.ts";
const sql = 'export const SQL_FILES = ["SELECT id FROM sessions"];';
const token = 'const raw = { name: "storage", version: "1.0.0" };';
const grants = (id: string, caps: string) => `export const grants = { [${id}]: { ${caps} } };`;
const DECL = "G2/raw-storage-manifest";
const GRANT = "G2/raw-storage-grant";
const IMPORT = "G3/raw-storage-import";
const CALL = "G3/raw-storage-api";
const adapter = "plugins/queue/pg-boss/src/postgres.ts";
const queue = "plugins/queue/pg-boss/src/index.ts";
const exactSql = "plugins/storage/auth/src/statements.ts";
const app = "apps/madarch/src/wire.ts";
const config = JSON.stringify({
  compilerOptions: { strict: true, paths: { "@alias": ["./packages/contracts/storage/src/index.ts"] } },
});
const storage = "packages/contracts/storage/src/index.ts";
const entries: [string, string, string][] = [
  [queue, 'import { storage } from "@madarch/contract-storage";', IMPORT],
  [queue, "tx.query(statement, params);", CALL],
  [queue, 'export const manifest = { requires: ["storage"] };', DECL],
  [local, 'import { storage } from "@madarch/contract-storage";', IMPORT],
  [local, 'export { storage as raw } from "@alias";', IMPORT],
  [local, 'void import("@madarch/contract-storage");', IMPORT],
  [local, 'void require("pg");', "G3/no-storage-dep"],
  [local, "declare const path: string;\nvoid import(path);", "G1/no-dynamic-import"],
  [local, 'export type X = typeof import("@alias");', IMPORT],
  [local, 'ctx.get({ name: "storage", version: "1.0.0" });', DECL],
  [local, 'export const manifest = { id: "auth-local", requires: ["storage"] };', DECL],
  [local, `${token} export const manifest = { id: "auth-local", optional: [raw.name] };`, DECL],
  [app, `${token} ${grants('"auth-local"', "read: [raw]")}`, GRANT],
  [app, grants('"auth-local"', 'provide: ["storage"]'), GRANT],
  ["tests/assembly.test.ts", grants('"auth-local"', 'read: ["storage"]'), GRANT],
  [
    "packages/contracts/auth/src/index.ts",
    "export type Write = (stage: (tx: object) => void) => void;",
    "G3/opaque-transaction",
  ],
  [local, 'export const manifest = { get requires() { return ["storage"]; } };', DECL],
  [local, 'export class Manifest { optional = ["storage"]; }', DECL],
  [local, `${token} export function setup({ get }: {get(t: typeof raw): void}) { get(raw); }`, DECL],
  [local, `${token} export function setup({ provide: bind }: {provide(t: typeof raw): void}) { bind(raw); }`, DECL],
  [app, grants('"auth-local"', 'get read() { return ["storage"]; }'), GRANT],
  [
    app,
    'const base = {"auth-storage-postgres": { read: ["storage"] }}; export const grants = {...base, "auth-local": base["auth-storage-postgres"]};',
    GRANT,
  ],
  ["test-support/assembly.ts", grants('"auth-local"', 'read: ["storage"]'), GRANT],
  [
    local,
    'export function run(tx: object) { const { query } = tx as {query?: unknown}; if (typeof query === "function") query(); }',
    CALL,
  ],
  [
    local,
    'export function run(tx: object) { const query = (tx as {query?: unknown}).query; if (typeof query === "function") query(); }',
    CALL,
  ],
  [
    local,
    "export function run(store: {outbox: {execute(): void}}) { const {execute} = store.outbox; execute(); }",
    CALL,
  ],
  [
    local,
    "export function run(store: {outbox: {execute(): void}}) { const {outbox: box} = store; box.execute(); }",
    CALL,
  ],
  ...["Tx", "unknown", "Record<string, unknown>", "object | undefined", "{}"].map((type): [string, string, string] => [
    "packages/contracts/auth/src/index.ts",
    `type Tx = object; export interface Q { queue(stage: (handle: ${type}) => void): void; }`,
    "G3/opaque-transaction",
  ]),
  ["plugins/storage/nearby/package.json", '{"dependencies":{"driver":"npm:@nicia-ai/typegraph"}}', "G3/no-storage-dep"],
  ["plugins/storage/nearby/package.json", '{"dependencies":{"raw":"npm:@madarch/contract-storage"}}', IMPORT],
  [local, "const { query: run } = tx; run(statement, params);", CALL],
  [local, "tx.query(statement, params);", CALL],
  [local, "outbox.execute(command);", CALL],
  [local, 'tx["query"](statement, params);', CALL],
  [local, "db.migrate(migration, checksum, apply);", CALL],
  ["plugins/storage/auth/src/other.ts", sql, "G3/no-sql-literal"],
  ["plugins/storage/auth/src/other.ts", 'const SQL_FILES = ["migration.sql"];', CALL],
  ["plugins/storage/nearby/src/statements.ts", sql, "G3/no-sql-literal"],
  ["plugins/storage/nearby/src/index.ts", 'const SQL_FILES = ["migration.sql"];', CALL],
  ["plugins/storage/nearby/package.json", '{"madarch":{"optional":["storage"]}}', DECL],
  ["plugins/storage/nearby/package.json", '{"dependencies":{"driver":"npm:pg@8"}}', "G3/no-storage-dep"],
];

export function runOwnerBoundaryFixtures(): number {
  const base = { "tsconfig.json": config, [storage]: 'export const storage = { name: "storage" } as const;' };
  const valid = {
    ...base,
    [owner]:
      'import { storage } from "@madarch/contract-storage"; export const manifest = { requires: [storage.name] };',
    [local]:
      'export const manifest = { requires: ["auth.store"] }; export function search(req: {query:string}) {const {query: text} = req; return text;} export function unpack(data: Record<string, unknown>) { return typeof data.query === "string" ? data.query : ""; }',
    "packages/contracts/auth/src/index.ts": "export type Validator = (payload: object) => boolean;",

    [adapter]:
      'import { storage } from "@madarch/contract-storage"; export const manifest = { requires: [storage.name] }; tx.query(statement, params);',
    [app]: `${grants('"auth-storage-postgres"', 'read: ["storage"]')} export const queueGrants = { "pg-boss": { read: ["storage"] } };`,
    [exactSql]: sql,
  };
  withTempDir(valid, (root) =>
    assertPass([...checkOwnerBoundary(root), ...runG3G4(root)], "exact infrastructure owners"),
  );
  for (const [file, code, rule] of entries) {
    withTempDir({ ...base, [file]: code }, (root) => {
      assertRule(
        [...checkOwnerBoundary(root), ...runG3G4(root), ...(rule.startsWith("G1/") ? runG1G2(root) : [])],
        rule,
        file,
        code.startsWith("declare const path") ? 2 : 1,
        code,
      );
    });
  }
  return entries.length;
}
