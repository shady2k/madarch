import type { NestDepth } from "./css-lex.ts";
import { advanceTrivia, stripComments, stripLeadingTrivia, trimValueRange, updateNest } from "./css-lex.ts";
import type { DeclSource } from "./types.ts";

export type CssDeclaration = {
  name: string;
  value: string;
  valueStart: number;
  valueEnd: number;
  mode: "light" | "dark";
  source: DeclSource;
};
export type ParsedTokensCss = {
  declarations: CssDeclaration[];
  lightBaseMap: Map<string, string>;
  lightSelectorMap: Map<string, string>;
  effectiveLightMap: Map<string, string>;
  darkMediaMap: Map<string, string>;
  darkSelectorMap: Map<string, string>;
  effectiveDarkMediaMap: Map<string, string>;
  effectiveDarkSelectorMap: Map<string, string>;
  hasLightSelector: boolean;
  hasDarkMedia: boolean;
  hasDarkSelector: boolean;
  allNames: string[];
};
type BlockContext = { mode: "light" | "dark"; source: DeclSource } | { mode: "other" };

const CUSTOM_PROP_RE = /^--[a-zA-Z0-9_-]+$/;
const DARK_ATTR_SEL_RE = /^(?::root)?\[\s*data-(?:doop-)?theme\s*=\s*(?:"dark"|'dark'|dark)\s*\]$/i;
const LIGHT_ATTR_SEL_RE = /^(?::root)?\[\s*data-(?:doop-)?theme\s*=\s*(?:"light"|'light'|light)\s*\]$/i;
const DARK_MEDIA_RE = /^@media\b.*prefers-color-scheme\s*:\s*dark\b/is;
const stripNot = (sel: string): string => sel.replace(/:not\([^)]*\)/gi, "").trim();
const isTopDelim = (ch: string, n: NestDepth): boolean =>
  n.paren === 0 && n.bracket === 0 && (ch === "{" || ch === ";");

function findMatchingBrace(css: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < css.length; ) {
    const next = advanceTrivia(css, i, css.length);
    if (next !== -1) {
      i = next;
      continue;
    }
    depth += css[i] === "{" ? 1 : css[i] === "}" ? -1 : 0;
    if (depth === 0) return i;
    i += 1;
  }
  throw new Error("Unclosed CSS block");
}

function splitSelectors(prelude: string): string[] {
  const parts: string[] = [];
  const nest: NestDepth = { paren: 0, bracket: 0 };
  let start = 0;
  for (let i = 0; i < prelude.length; ) {
    const next = advanceTrivia(prelude, i, prelude.length);
    if (next !== -1) {
      i = next;
      continue;
    }
    const ch = prelude[i] ?? "";
    if (ch === "," && nest.paren === 0 && nest.bracket === 0) {
      parts.push(prelude.slice(start, i).trim());
      start = i + 1;
    } else updateNest(ch, nest);
    i += 1;
  }
  return [...parts, prelude.slice(start).trim()].filter(Boolean);
}

const matchSel = (p: string, fn: (s: string) => boolean): boolean => splitSelectors(p).some((s) => fn(stripNot(s)));
const isDarkSel = (p: string): boolean => matchSel(p, (s) => DARK_ATTR_SEL_RE.test(s));
const isLightAttrSel = (p: string): boolean => matchSel(p, (s) => LIGHT_ATTR_SEL_RE.test(s));
const isBaseRootSel = (p: string): boolean => matchSel(p, (s) => s === ":root");
const mediaLeafCtx = (leaf: string): BlockContext =>
  isBaseRootSel(leaf) || isDarkSel(leaf) ? { mode: "dark", source: "dark-media" } : { mode: "other" };

function classifyContext(stack: readonly string[]): BlockContext {
  const leaf = stack[stack.length - 1] ?? "";
  if (leaf.startsWith("@")) return { mode: "other" };
  if (isLightAttrSel(leaf)) return { mode: "light", source: "light-selector" };
  if (stack.some((p) => DARK_MEDIA_RE.test(p))) return mediaLeafCtx(leaf);
  if (isDarkSel(leaf)) return { mode: "dark", source: "dark-selector" };
  return isBaseRootSel(leaf) ? { mode: "light", source: "light-base" } : { mode: "other" };
}

function scanStatementEnd(css: string, start: number, limit: number): number {
  const nest: NestDepth = { paren: 0, bracket: 0 };
  for (let i = start; i < limit; ) {
    const next = advanceTrivia(css, i, limit);
    if (next !== -1) {
      i = next;
      continue;
    }
    const ch = css[i] ?? "";
    if (!updateNest(ch, nest)) throw new Error(`Unexpected "${ch}" in CSS`);
    if (isTopDelim(ch, nest)) return i;
    i += 1;
  }
  if (nest.paren !== 0 || nest.bracket !== 0) throw new Error("Unclosed parenthesis or bracket in CSS");
  return limit;
}

function findDeclColon(css: string, start: number, end: number): number {
  const nest: NestDepth = { paren: 0, bracket: 0 };
  for (let i = start; i < end; ) {
    const next = advanceTrivia(css, i, end);
    if (next !== -1) {
      i = next;
      continue;
    }
    const ch = css[i] ?? "";
    if (ch === ":" && nest.paren === 0 && nest.bracket === 0) return i;
    if (!updateNest(ch, nest)) throw new Error(`Unexpected "${ch}" in CSS`);
    i += 1;
  }
  return -1;
}

function parseDeclaration(css: string, start: number, end: number, ctx: BlockContext): CssDeclaration | null {
  if (ctx.mode === "other") return null;
  const colon = findDeclColon(css, start, end);
  if (colon === -1) return null;
  const name = stripComments(css.slice(start, colon)).trim();
  if (!CUSTOM_PROP_RE.test(name)) return null;
  const r = trimValueRange(css, colon + 1, end);
  return { name, value: css.slice(r.start, r.end), valueStart: r.start, valueEnd: r.end, ...ctx };
}

function parseBlock(css: string, start: number, end: number, stack: readonly string[], out: CssDeclaration[]): void {
  const ctx = classifyContext(stack);
  for (let idx = start; idx < end; ) {
    const stmtStart = stripLeadingTrivia(css, idx, end);
    if (stmtStart >= end) return;
    const stop = scanStatementEnd(css, stmtStart, end);
    if (css[stop] === "{") {
      const close = findMatchingBrace(css, stop);
      const prelude = stripComments(css.slice(stmtStart, stop)).trim().replace(/\s+/g, " ");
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
  const [lb, ls, dm, ds] = [
    new Map<string, string>(),
    new Map<string, string>(),
    new Map<string, string>(),
    new Map<string, string>(),
  ];
  const bySource = { "light-base": lb, "light-selector": ls, "dark-media": dm, "dark-selector": ds };
  const names = new Set<string>();
  for (const decl of declarations) {
    names.add(decl.name);
    bySource[decl.source].set(decl.name, decl.value);
  }
  return {
    declarations,
    lightBaseMap: lb,
    lightSelectorMap: ls,
    effectiveLightMap: new Map([...lb, ...ls]),
    darkMediaMap: dm,
    darkSelectorMap: ds,
    effectiveDarkMediaMap: new Map([...lb, ...dm]),
    effectiveDarkSelectorMap: new Map([...lb, ...ds]),
    hasLightSelector: ls.size > 0,
    hasDarkMedia: dm.size > 0,
    hasDarkSelector: ds.size > 0,
    allNames: [...names].sort(),
  };
}
