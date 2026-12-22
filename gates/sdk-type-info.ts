import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { readJson } from "./scan.ts";
import type { TypeInfo } from "./sdk-component-props.ts";

function isOpenType(checker: ts.TypeChecker, type: ts.Type): boolean {
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true;
  if (checker.getIndexInfoOfType(type, ts.IndexKind.String) !== undefined) return true;
  return type.isIntersection() && type.types.some((part) => isOpenType(checker, part));
}

export function computeTypeInfo(checker: ts.TypeChecker, rawType: ts.Type): TypeInfo {
  const type = checker.getNonNullableType(rawType);
  return {
    members: new Set(checker.getPropertiesOfType(type).map((p) => p.name)),
    open: isOpenType(checker, type),
  };
}

function isFalseLiteral(checker: ts.TypeChecker, type: ts.Type): boolean {
  return Boolean(type.flags & ts.TypeFlags.BooleanLiteral) && checker.typeToString(type) === "false";
}

export function computeSpreadBranches(checker: ts.TypeChecker, rawType: ts.Type): TypeInfo[] {
  const type = checker.getNonNullableType(rawType);
  if (type.isUnion()) return type.types.flatMap((part) => computeSpreadBranches(checker, part));
  if (isFalseLiteral(checker, type)) return [];
  return [computeTypeInfo(checker, type)];
}

export function normRel(root: string, file: string): string {
  const realRoot = fs.realpathSync(root);
  const abs = path.isAbsolute(file) ? file : path.resolve(realRoot, file);
  return path
    .relative(realRoot, fs.existsSync(abs) ? fs.realpathSync(abs) : abs)
    .split(path.sep)
    .join("/");
}

function registerContractDir(root: string, rel: string, dirs: Map<string, string>, entries: string[]): void {
  const [pkgPath, entry] = [path.join(root, rel, "package.json"), path.join(root, rel, "src/index.ts")];
  if (!fs.existsSync(pkgPath) || !fs.existsSync(entry)) return;
  const pkgName = readJson(pkgPath).name;
  if (typeof pkgName !== "string") return;
  dirs.set(`${rel}/`, pkgName);
  entries.push(path.resolve(entry));
}

export function discoverContracts(root: string): { dirs: Map<string, string>; entries: string[] } {
  const [dirs, entries] = [new Map<string, string>(), [] as string[]];
  const contractsDir = path.join(root, "packages/contracts");
  const sub = fs.existsSync(contractsDir) ? fs.readdirSync(contractsDir).sort() : [];
  for (const rel of ["packages/plugin-api", ...sub.map((n) => `packages/contracts/${n}`)]) {
    registerContractDir(root, rel, dirs, entries);
  }
  return { dirs, entries };
}
