import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

export type Violation = { rule: string; file: string; line: number; message: string; severity?: "error" | "warn" };
export const STRICT_EXTS = new Set([".ts", ".tsx", ".mts", ".cts"]);
export const CODE_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".cjs", ".mjs"]);
export const TS_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".cjs", ".mjs"]);
const SCRIPT_KIND: Record<string, ts.ScriptKind> = {
  ".ts": ts.ScriptKind.TS,
  ".mts": ts.ScriptKind.TS,
  ".cts": ts.ScriptKind.TS,
  ".tsx": ts.ScriptKind.TSX,
  ".js": ts.ScriptKind.JS,
  ".mjs": ts.ScriptKind.JS,
  ".cjs": ts.ScriptKind.JS,
  ".jsx": ts.ScriptKind.JSX,
};
const SKIP = new Set(["node_modules", ".git", ".tmp", "vendor"]);
export const add = (o: Violation[], rule: string, file: string, line: number, message: string): void => {
  o.push({ rule, file, line, message });
};
export const warn = (o: Violation[], rule: string, file: string, line: number, message: string): void => {
  o.push({ rule, file, line, message, severity: "warn" });
};
export const isWarning = (v: Violation): boolean => v.severity === "warn";
export function walkFiles(root: string, exts?: Set<string>): string[] {
  const realRoot = fs.realpathSync(root);
  const out: string[] = [];
  const stack = [realRoot];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (!dir) continue;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const full = path.join(dir, e.name);
      const real = fs.realpathSync(full);
      if (fs.statSync(real).isDirectory()) stack.push(real);
      else if (!exts || exts.has(path.extname(e.name)))
        out.push(path.relative(realRoot, full).split(path.sep).join("/"));
    }
  }
  return out.sort();
}
export const parseTs = (r: string, rel: string): ts.SourceFile =>
  ts.createSourceFile(
    rel,
    fs.readFileSync(path.join(r, rel), "utf8"),
    ts.ScriptTarget.Latest,
    true,
    SCRIPT_KIND[path.extname(rel)] ?? ts.ScriptKind.TS,
  );
export const lineOf = (sf: ts.SourceFile, pos: number): number => sf.getLineAndCharacterOfPosition(pos).line + 1;
export type JsonPrimitive = string | number | boolean | null;
export type JsonArray = readonly (JsonValue | undefined)[];
export type JsonObject = { readonly [key: string]: JsonValue | undefined };
export type JsonValue = JsonPrimitive | JsonObject | JsonArray;

export function readJson(p: string): JsonObject {
  const raw = JSON.parse(fs.readFileSync(p, "utf8")) as JsonValue;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error(`Bad JSON: ${p}`);
  return raw as JsonObject;
}
export function loadTsOptions(root: string): ts.CompilerOptions {
  const p = path.join(root, "tsconfig.json");
  const r = fs.existsSync(p) ? ts.readConfigFile(p, (f) => fs.readFileSync(f, "utf8")) : { error: true, config: {} };
  return r.error
    ? { moduleResolution: ts.ModuleResolutionKind.Bundler }
    : ts.parseJsonConfigFileContent(r.config, ts.sys, root).options;
}
export function resolveSpec(
  root: string,
  from: string,
  spec: string,
  opts: ts.CompilerOptions,
  cache?: ts.ModuleResolutionCache,
): string | null {
  const res = ts.resolveModuleName(spec, path.join(root, from), opts, ts.sys, cache).resolvedModule;
  if (!res) return null;
  const tgt = fs.existsSync(res.resolvedFileName) ? fs.realpathSync(res.resolvedFileName) : res.resolvedFileName;
  return path.relative(fs.realpathSync(root), tgt).split(path.sep).join("/");
}

export function sdkType(program: ts.Program, root: string, name: string): ts.Symbol | undefined {
  const file = program.getSourceFile(path.resolve(root, "packages/plugin-api/src/index.ts"));
  const checker = program.getTypeChecker();
  const module = file && checker.getSymbolAtLocation(file);
  return module && checker.getExportsOfModule(module).find((symbol) => symbol.name === name);
}
