import { advanceTrivia, stripLeadingTrivia, trimValueRange } from "./css-lex.ts";
import type { DarkSource } from "./types.ts";

export type CssDeclaration = {
  name: string;
  value: string;
  valueStart: number;
  valueEnd: number;
  mode: "light" | "dark";
  darkSource?: DarkSource | undefined;
};

export type ParsedTokensCss = {
  declarations: CssDeclaration[];
  lightMap: Map<string, string>;
  darkMediaMap: Map<string, string>;
  darkSelectorMap: Map<string, string>;
  effectiveDarkMap: Map<string, string>;
  allNames: string[];
};

type BlockContext = { mode: "light" | "dark" | "other"; darkSource?: DarkSource | undefined };

const DARK_ATTR_RE = /\[\s*data-(?:doop-)?theme\s*=\s*(?:"dark"|'dark'|dark)\s*\]/i;
const LIGHT_ATTR_RE = /\[\s*data-(?:doop-)?theme\s*=\s*(?:"light"|'light'|light)\s*\]/i;
const DARK_MEDIA_RE = /^@media\b.*prefers-color-scheme\s*:\s*dark\b/is;

function findMatchingBrace(css: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < css.length; ) {
    const next = advanceTrivia(css, i);
    if (next !== -1) {
      i = next;
      continue;
    }
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") depth -= 1;
    if (depth === 0) return i;
    i += 1;
  }
  return css.length;
}

function splitSelectors(prelude: string): string[] {
  const parts: string[] = [];
  let [start, nest] = [0, 0];
  for (let i = 0; i < prelude.length; i += 1) {
    const ch = prelude[i];
    if (ch === "(" || ch === "[") nest += 1;
    else if (ch === ")" || ch === "]") nest = Math.max(0, nest - 1);
    else if (ch === "," && nest === 0) {
      parts.push(prelude.slice(start, i).trim());
      start = i + 1;
    }
  }
  return [...parts, prelude.slice(start).trim()].filter(Boolean);
}

const stripNot = (sel: string): string => sel.replace(/:not\([^)]*\)/gi, "").trim();
const isDarkSel = (p: string): boolean => splitSelectors(p).some((s) => DARK_ATTR_RE.test(stripNot(s)));
const isLightSel = (p: string): boolean =>
  splitSelectors(p).some((s) => stripNot(s) === ":root" && !LIGHT_ATTR_RE.test(stripNot(s)));

function classifyContext(stack: readonly string[]): BlockContext {
  const leaf = stack[stack.length - 1] ?? "";
  if (leaf.startsWith("@")) return { mode: "other" };
  if (stack.some((p) => DARK_MEDIA_RE.test(p))) {
    return isLightSel(leaf) || isDarkSel(leaf) ? { mode: "dark", darkSource: "media" } : { mode: "other" };
  }
  if (isDarkSel(leaf)) return { mode: "dark", darkSource: "selector" };
  return isLightSel(leaf) ? { mode: "light" } : { mode: "other" };
}

function scanStatementEnd(css: string, start: number, limit: number): number {
  for (let i = start; i < limit; ) {
    const next = advanceTrivia(css, i);
    if (next !== -1) i = next;
    else if (css[i] === "{" || css[i] === ";") return i;
    else i += 1;
  }
  return limit;
}

function parseDeclaration(css: string, start: number, end: number, ctx: BlockContext): CssDeclaration | null {
  if (ctx.mode === "other") return null;
  const colon = css.indexOf(":", start);
  if (colon === -1 || colon >= end) return null;
  const name = css.slice(start, colon).trim();
  if (!name.startsWith("--")) return null;
  const r = trimValueRange(css, colon + 1, end);
  return {
    name,
    value: css.slice(r.start, r.end),
    valueStart: r.start,
    valueEnd: r.end,
    mode: ctx.mode,
    darkSource: ctx.darkSource,
  };
}

function parseBlock(css: string, start: number, end: number, stack: readonly string[], out: CssDeclaration[]): void {
  const ctx = classifyContext(stack);
  for (let idx = start; idx < end; ) {
    const stmtStart = stripLeadingTrivia(css, idx, end);
    if (stmtStart >= end) return;
    const stop = scanStatementEnd(css, stmtStart, end);
    if (css[stop] === "{") {
      const close = findMatchingBrace(css, stop);
      const prelude = css
        .slice(stmtStart, stop)
        .replace(/\/\*[\s\S]*?\*\//g, " ")
        .trim()
        .replace(/\s+/g, " ");
      parseBlock(css, stop + 1, Math.min(close, end), [...stack, prelude], out);
      idx = close + 1;
    } else {
      const decl = parseDeclaration(css, stmtStart, stop, ctx);
      if (decl) out.push(decl);
      idx = stop + 1;
    }
  }
}

export function parseTokensCss(css: string): ParsedTokensCss {
  const declarations: CssDeclaration[] = [];
  parseBlock(css, 0, css.length, [], declarations);
  const lightMap = new Map<string, string>();
  const darkMediaMap = new Map<string, string>();
  const darkSelectorMap = new Map<string, string>();
  const names = new Set<string>();
  for (const decl of declarations) {
    names.add(decl.name);
    if (decl.mode === "light") lightMap.set(decl.name, decl.value);
    else (decl.darkSource === "media" ? darkMediaMap : darkSelectorMap).set(decl.name, decl.value);
  }
  const effectiveDarkMap = new Map([...lightMap, ...darkMediaMap, ...darkSelectorMap]);
  return { declarations, lightMap, darkMediaMap, darkSelectorMap, effectiveDarkMap, allNames: [...names].sort() };
}
