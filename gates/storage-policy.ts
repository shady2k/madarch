import owners from "./storage-owners.json";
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
  return pkgDir === owners.driver && PG_SPECS.has(spec);
}

export const rawContract = "@madarch/contract-storage";
export const rawName = "storage";
export const rawContractDir = "packages/contracts/storage";
export const isStorageReader = (dir: string | null): boolean => dir !== null && Object.hasOwn(owners.readers, dir);
export const isStorageDriver = (dir: string | null): boolean => dir === owners.driver;
export const isStorageOwner = (dir: string | null): boolean => isStorageDriver(dir) || isStorageReader(dir);
export const isSqlFile = (file: string): boolean => owners.sqlFiles.includes(file);
export const mayGrantStorage = (id: string | undefined, provide: boolean): boolean =>
  provide ? id === owners.provider : Object.values(owners.readers).some((reader) => reader === id);
