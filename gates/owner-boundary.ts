import path from "node:path";
import ts from "typescript";
import { checkOwnerAccess } from "./owner-access.ts";
import { OwnerCapabilities } from "./owner-capabilities.ts";
import { isProductPath, npmNameOf, packageDirOf } from "./policy.ts";
import {
  add,
  loadTsOptions,
  readJson,
  TS_EXTS,
  walkFiles,
  type JsonObject,
  type JsonValue,
  type Violation,
} from "./scan.ts";
import {
  isStorageOwner,
  isStorageReader,
  isStorageRef,
  isStorageSpecAllowed,
  rawContract,
  rawName,
} from "./storage-policy.ts";
import { TokenNames } from "./token-name.ts";

const record = (v: JsonValue | undefined): JsonObject =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as JsonObject) : {};
const deps = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const capName = (cap: JsonValue | undefined): JsonValue | undefined =>
  typeof cap === "string" ? cap : record(cap).name;

function checkDependencies(json: JsonObject, file: string, out: Violation[]): void {
  const dir = packageDirOf(file);
  for (const [key, version] of deps.flatMap((field) => Object.entries(record(json[field])))) {
    const spec =
      typeof version === "string" && version.startsWith("npm:") ? version.slice(4).replace(/(?<=.)@[^@]*$/, "") : key;
    if (isStorageRef(spec, null) && !isStorageSpecAllowed(dir, spec)) add(out, "G3/no-storage-dep", file, 1, key);
    if (npmNameOf(spec) === rawContract && !isStorageOwner(dir, file)) add(out, "G3/raw-storage-import", file, 1, key);
  }
}

function checkJson(root: string, file: string, out: Violation[]): void {
  const json = readJson(path.join(root, file));
  checkDependencies(json, file, out);
  if (isStorageReader(packageDirOf(file), file)) return;
  for (const manifest of [json, record(json.madarch), record(json.manifest), record(record(json.madarch).manifest)]) {
    for (const field of ["requires", "optional"]) {
      const caps = manifest[field];
      if (Array.isArray(caps) && caps.some((cap: JsonValue | undefined) => capName(cap) === rawName))
        add(out, "G2/raw-storage-manifest", file, 1, field);
    }
  }
}

export function checkOwnerBoundary(root: string): Violation[] {
  const out: Violation[] = [];
  const files = walkFiles(root, TS_EXTS).filter((f) => isProductPath(f) || /^(tests|test-support)\//.test(f));
  const compiler = { ...loadTsOptions(root), allowJs: true };
  const program = ts.createProgram(
    files.map((file) => path.resolve(root, file)),
    compiler,
  );
  const checker = program.getTypeChecker();
  const names = new TokenNames(checker);
  const capabilities = new OwnerCapabilities(checker, names);
  const resolution = ts.createModuleResolutionCache(root, (file) => file, compiler);
  const context = { root, compiler, names, checker, out, resolution };
  for (const file of files) {
    if (file.endsWith(".fixtures.ts")) continue;
    const source = program.getSourceFile(path.resolve(root, file));
    if (!source) continue;
    const visit = (node: ts.Node): void => {
      checkOwnerAccess(context, node, source, file);
      capabilities.check(node, source, file, out);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  for (const file of walkFiles(root, new Set([".json"])).filter((f) => f.endsWith("/package.json") && isProductPath(f)))
    checkJson(root, file, out);
  return out;
}
