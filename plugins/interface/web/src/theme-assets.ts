import fs from "node:fs";
import path from "node:path";
import { compile } from "tailwindcss";
import type { UiModule } from "@madarch/contract-ui";

type ThemeModule = Extract<UiModule, { readonly slot: "theme" }>;

const FALLBACK_CSS = `:root { color-scheme: light dark; }\nbody { margin: 0; font-family: system-ui, sans-serif; }\n`;
const CLASS_TOKEN_RE = /[A-Za-z0-9_:/[\]().%!-]+/g;
const ASSET_NAME_RE = /^[A-Za-z0-9._-]+\.woff2$/;

function walkSourceFiles(dir: string, out: string[]): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkSourceFiles(full, out);
    else if (/\.(ts|tsx|js|jsx|html)$/.test(entry.name)) out.push(full);
  }
}

function isBalanced(token: string, open: string, close: string): boolean {
  let depth = 0;
  for (const ch of token) {
    if (ch === open) depth += 1;
    else if (ch === close) depth -= 1;
    if (depth < 0) return false;
  }
  return depth === 0;
}

function isValidCandidate(token: string): boolean {
  if (!isBalanced(token, "[", "]") || !isBalanced(token, "(", ")") || token.includes("][")) return false;
  if (token.startsWith("[")) return /^\[[A-Za-z_&-][A-Za-z0-9_.*>&\s-]*:[^[\]]+\]$/.test(token);
  return true;
}

function collectCandidates(dirs: readonly string[]): string[] {
  const tokens = new Set<string>();
  const files: string[] = [];
  for (const dir of dirs) walkSourceFiles(dir, files);
  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    for (const match of content.matchAll(CLASS_TOKEN_RE)) {
      if (match[0] && isValidCandidate(match[0])) tokens.add(match[0]);
    }
  }
  return [...tokens];
}

function resolveTailwindEntry(): string {
  return Bun.resolveSync("tailwindcss/index.css", import.meta.dirname);
}

function loadStylesheet(id: string, base: string): Promise<{ path: string; base: string; content: string }> {
  const target = id === "tailwindcss" ? resolveTailwindEntry() : path.resolve(base, id);
  return Promise.resolve({
    path: target,
    base: path.dirname(target),
    content: fs.readFileSync(target, "utf8"),
  });
}

async function compileThemeCss(source: string, baseDir: string, candidateDirs: readonly string[]): Promise<Blob> {
  if (!source.includes("@import") && !source.includes("@theme") && !source.includes("@layer")) {
    return new Blob([source], { type: "text/css; charset=utf-8" });
  }
  const input = source.includes('@import "tailwindcss"') ? source : `@import "tailwindcss";\n${source}`;
  const compiled = await compile(input, { base: baseDir, loadStylesheet });
  const css = compiled.build(collectCandidates(candidateDirs));
  return new Blob([css], { type: "text/css; charset=utf-8" });
}

function activeTheme(modules: readonly (UiModule | undefined)[]): ThemeModule | undefined {
  return modules.find((mod): mod is ThemeModule => mod?.slot === "theme");
}

function themeKey(theme: ThemeModule): string {
  return `${theme.themeId}:${theme.cssEntry ?? ""}:${theme.css ?? ""}`;
}

export function readThemeAsset(modules: readonly (UiModule | undefined)[], filename: string): Blob | undefined {
  if (!ASSET_NAME_RE.test(filename)) return undefined;
  const dir = activeTheme(modules)?.assetsDir;
  if (!dir) return undefined;
  const resolved = path.resolve(dir, filename);
  if (path.dirname(resolved) !== path.resolve(dir) || !fs.existsSync(resolved)) return undefined;
  return new Blob([new Uint8Array(fs.readFileSync(resolved))], { type: "font/woff2" });
}

export function createThemeCssProvider(read: () => readonly (UiModule | undefined)[]) {
  const cache = new Map<string, Promise<Blob>>();
  const primitivesDir = path.resolve(import.meta.dirname, "../../../../packages/ui-primitives/src");
  const pluginsDir = path.resolve(import.meta.dirname, "../../../../plugins");

  return async (): Promise<Blob> => {
    const theme = activeTheme(read());
    if (!theme) return new Blob([FALLBACK_CSS], { type: "text/css; charset=utf-8" });
    const key = themeKey(theme);
    let built = cache.get(key);
    if (!built) {
      const source = theme.css ?? (theme.cssEntry ? fs.readFileSync(theme.cssEntry, "utf8") : FALLBACK_CSS);
      const baseDir = theme.cssEntry ? path.dirname(theme.cssEntry) : import.meta.dirname;
      built = compileThemeCss(source, baseDir, [primitivesDir, pluginsDir]).catch((err: unknown) => {
        cache.delete(key);
        throw err;
      });
      cache.set(key, built);
    }
    return built;
  };
}
