import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

export interface Violation {
  rule: string;
  file: string;
  line: number;
  message: string;
}

const SKIP = new Set(["node_modules", ".git", ".tmp"]);

export function add(out: Violation[], rule: string, file: string, line: number, message: string): void {
  out.push({ rule, file, line, message });
}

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
      else if (!exts || exts.has(path.extname(e.name))) {
        out.push(path.relative(realRoot, full).split(path.sep).join("/"));
      }
    }
  }
  return out.sort();
}

export function parseTs(root: string, relFile: string): ts.SourceFile {
  return ts.createSourceFile(relFile, fs.readFileSync(path.join(root, relFile), "utf8"), ts.ScriptTarget.Latest, true);
}

export function lineOf(sf: ts.SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

export function readJson(filePath: string): Record<string, unknown> {
  const raw: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error(`Bad JSON: ${filePath}`);
  return raw as Record<string, unknown>;
}
