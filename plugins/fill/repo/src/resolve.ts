import type { SourceFile } from "@madarch/contract-source";

const RESOLVE_EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const JS_TO_TS: Readonly<Record<string, readonly string[]>> = {
  ".js": [".ts", ".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
  ".jsx": [".tsx"],
};
const LANG_MAP: Readonly<Record<string, string>> = {
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".md": "markdown",
  ".mdx": "markdown",
  ".sql": "sql",
  ".json": "json",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".css": "css",
  ".html": "html",
  ".sh": "shell",
};

export function languageOf(rel: string): string | null {
  const dot = rel.lastIndexOf(".");
  const ext = dot >= 0 ? rel.slice(dot).toLowerCase() : "";
  return LANG_MAP[ext] ?? null;
}

function normalizePosix(base: string, spec: string): string {
  const parts = base ? base.split("/") : [];
  for (const seg of spec.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

function candidatePaths(resolved: string): string[] {
  const out = [resolved];
  const dot = resolved.lastIndexOf(".");
  const ext = dot >= 0 && dot > resolved.lastIndexOf("/") ? resolved.slice(dot) : "";
  for (const mapped of JS_TO_TS[ext] ?? []) out.push(`${resolved.slice(0, -ext.length)}${mapped}`);
  for (const e of RESOLVE_EXTS) out.push(`${resolved}${e}`);
  for (const e of RESOLVE_EXTS) out.push(`${resolved}/index${e}`);
  return out;
}

type Json = string | number | boolean | null | Json[] | JsonObject;
interface JsonObject {
  readonly [key: string]: Json | undefined;
}

type Manifest = {
  readonly name: string;
  readonly exports: string | ReadonlyMap<string, string> | null | undefined;
  readonly main: string | undefined;
};

function ownString(value: JsonObject, key: string): string | undefined {
  const field = Object.hasOwn(value, key) ? value[key] : undefined;
  return typeof field === "string" ? field : undefined;
}

function packageExports(value: Json | undefined): Manifest["exports"] {
  if (value === undefined || typeof value === "string") return value;
  if (value === null || typeof value !== "object") return null;
  const targets = new Map<string, string>();
  for (const [key, target] of Object.entries(value)) {
    if (typeof target === "string") targets.set(key, target);
  }
  return targets;
}

export function parsePackageManifest(content: string): Manifest | undefined {
  let value: Json;
  try {
    // Without a reviver JSON.parse can only return JSON values, not a manifest.
    value = JSON.parse(content) as Json;
  } catch {
    return undefined;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const name = ownString(value, "name");
  if (!name?.trim()) return undefined;
  return { name, exports: packageExports(value.exports), main: ownString(value, "main") };
}

function readManifest({ path, binary, content }: SourceFile): Manifest | undefined {
  if (binary || (path !== "package.json" && !path.endsWith("/package.json"))) return undefined;
  return parsePackageManifest(content);
}

function exportAt(exports: string | ReadonlyMap<string, string> | null, key: string): string | undefined {
  if (typeof exports === "string") return key === "." ? exports : undefined;
  return exports?.get(key);
}

function packageTarget(manifest: Manifest, subpath: string): string | undefined {
  const exports = manifest.exports;
  if (exports === undefined) return subpath || (manifest.main ?? "index");
  const target = exportAt(exports, subpath ? `./${subpath}` : ".");
  return target?.startsWith("./") ? target : undefined;
}

function packagePath(
  specifier: string,
  packages: ReadonlyMap<string, { readonly dir: string; readonly manifest: Manifest }>,
): string | undefined {
  const segments = specifier.split("/");
  const nameSize = specifier.startsWith("@") ? 2 : 1;
  const pkg = packages.get(segments.slice(0, nameSize).join("/"));
  if (!pkg) return undefined;
  const target = packageTarget(pkg.manifest, segments.slice(nameSize).join("/"));
  if (!target || target.startsWith("/") || target.split("/").includes("..")) return undefined;
  return normalizePosix(pkg.dir, target);
}

export function createImportResolver(files: readonly SourceFile[], fileSet: ReadonlySet<string>) {
  const packages = new Map<string, { readonly dir: string; readonly manifest: Manifest }>();
  const ambiguous = new Set<string>();
  for (const file of files) {
    const manifest = readManifest(file);
    if (!manifest) continue;
    if (packages.has(manifest.name)) ambiguous.add(manifest.name);
    const dir = file.path.slice(0, Math.max(0, file.path.lastIndexOf("/")));
    packages.set(manifest.name, { dir, manifest });
  }
  for (const name of ambiguous) packages.delete(name);
  return (fromFile: string, specifier: string): string | undefined => {
    const baseDir = fromFile.slice(0, Math.max(0, fromFile.lastIndexOf("/")));
    const path = specifier.startsWith(".") ? normalizePosix(baseDir, specifier) : packagePath(specifier, packages);
    return path === undefined ? undefined : candidatePaths(path).find((candidate) => fileSet.has(candidate));
  };
}
