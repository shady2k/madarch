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

type Manifest = {
  readonly name: string;
  readonly exports?: unknown;
  readonly main?: unknown;
};

function readManifest({ path, binary, content }: SourceFile): Manifest | undefined {
  if (binary || (path !== "package.json" && !path.endsWith("/package.json"))) return undefined;
  try {
    const manifest = JSON.parse(content) as Manifest | null;
    if (typeof manifest?.name === "string" && manifest.name.trim()) return manifest;
  } catch {
    return undefined;
  }
  return undefined;
}

function exportAt(exports: unknown, key: string): unknown {
  if (typeof exports === "string") return key === "." ? exports : undefined;
  if (exports === null || typeof exports !== "object" || !Object.hasOwn(exports, key)) return undefined;
  return (exports as Record<string, unknown>)[key];
}

function packageTarget(manifest: Manifest, subpath: string): string | undefined {
  const exports = manifest.exports;
  if (exports === undefined) {
    return subpath || (typeof manifest.main === "string" ? manifest.main : "index");
  }
  const key = subpath ? `./${subpath}` : ".";
  const target = exportAt(exports, key);
  return typeof target === "string" && target.startsWith("./") ? target : undefined;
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
