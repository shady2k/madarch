import { nodeModulesPkg, npmNameOf } from "./policy.ts";

const STORAGE_PKGS = new Set(
  "pg,postgres,sqlite,better-sqlite3,drizzle-orm,typegraph,@nicia-ai/typegraph,bun:sqlite,node:sqlite".split(","),
);
const PG_SPECS = new Set(["pg"]);
export function isStorageRef(spec: string, res: string | null): boolean {
  const raw = nodeModulesPkg(res);
  const rp = raw?.startsWith("@types/") ? raw.slice(7) : raw;
  return STORAGE_PKGS.has(npmNameOf(spec)) || (rp !== null && STORAGE_PKGS.has(rp));
}
export function isStorageSpecAllowed(pkgDir: string | null, spec: string): boolean {
  return pkgDir === "plugins/storage/postgres" && PG_SPECS.has(spec);
}
