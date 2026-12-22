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

export function resolveRelativeImport(
  fromFile: string,
  specifier: string,
  fileSet: ReadonlySet<string>,
): string | null {
  if (!specifier.startsWith(".")) return null;
  const slash = fromFile.lastIndexOf("/");
  const baseDir = slash >= 0 ? fromFile.slice(0, slash) : "";
  const target = normalizePosix(baseDir, specifier);
  return candidatePaths(target).find((candidate) => fileSet.has(candidate)) ?? null;
}
