import { validateCssDeclarationValue } from "./css-lex.ts";
import type { CssDeclaration, ParsedTokensCss } from "./css.ts";
import { parseTokensCss } from "./css.ts";
import { isAliasValue, normalizeTokenValue, resolveAliases, resolveReplacementValue } from "./normalize.ts";
import type { DoopSnapshot, SnapshotToken, TokenMode } from "./types.ts";

export type SyncEdit = {
  name: string;
  mode: TokenMode;
  start: number;
  end: number;
  oldValue: string;
  newValue: string;
};

export type SyncError = { name: string; mode: TokenMode; value: string; reason: string };
export type MissingToken = {
  name: string;
  mode: TokenMode;
  context: string;
  value: string;
  reason: "missing_declaration" | "missing_dark_override";
};

export type SyncPlan = {
  edits: SyncEdit[];
  errors: SyncError[];
  skippedAliases: string[];
  codeOnly: string[];
  missingInCode: MissingToken[];
};

function getTokenModeValue(token: SnapshotToken, mode: TokenMode): string | undefined {
  if (mode === "light") return token.light ?? token.value;
  if (token.dark !== undefined) return token.dark;
  return token.light === undefined ? token.value : undefined;
}

export function buildDoopMaps(tokens: readonly SnapshotToken[]): {
  light: Map<string, string>;
  dark: Map<string, string>;
  names: Set<string>;
} {
  const light = new Map<string, string>();
  const dark = new Map<string, string>();
  const names = new Set<string>();
  for (const token of tokens) {
    names.add(token.name);
    const lv = getTokenModeValue(token, "light");
    const dv = getTokenModeValue(token, "dark");
    if (lv !== undefined) light.set(token.name, lv);
    if (dv !== undefined) dark.set(token.name, dv);
  }
  return { light, dark, names };
}

function validateDoopValues(mode: TokenMode, doopMap: ReadonlyMap<string, string>, errors: SyncError[]): void {
  for (const [name, raw] of [...doopMap.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const resolved = resolveAliases(raw, doopMap);
    const syntaxError = validateCssDeclarationValue(resolved);
    if (syntaxError !== null) errors.push({ name, mode, value: resolved, reason: syntaxError });
  }
}

function considerDeclaration(
  decl: CssDeclaration,
  doopMap: ReadonlyMap<string, string>,
  edits: SyncEdit[],
  errors: SyncError[],
  skippedAliases: Set<string>,
): void {
  const doopRaw = doopMap.get(decl.name);
  if (doopRaw === undefined) return;
  if (isAliasValue(decl.value)) {
    skippedAliases.add(`${decl.mode}:${decl.name}`);
    return;
  }
  const resolvedDoop = resolveAliases(doopRaw, doopMap);
  if (validateCssDeclarationValue(resolvedDoop) !== null) return;
  if (normalizeTokenValue(resolvedDoop) === normalizeTokenValue(decl.value)) return;
  const replacement = resolveReplacementValue(decl.value, resolvedDoop);
  if ("error" in replacement) {
    errors.push({ name: decl.name, mode: decl.mode, value: resolvedDoop, reason: replacement.error });
    return;
  }
  edits.push({
    name: decl.name,
    mode: decl.mode,
    start: decl.valueStart,
    end: decl.valueEnd,
    oldValue: decl.value,
    newValue: replacement.value,
  });
}

function listMissingLight(doopLight: ReadonlyMap<string, string>, parsed: ParsedTokensCss): MissingToken[] {
  const out: MissingToken[] = [];
  for (const [name, value] of [...doopLight.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (!parsed.lightBaseMap.has(name) && !parsed.lightSelectorMap.has(name)) {
      out.push({ name, mode: "light", context: "light", value, reason: "missing_declaration" });
    }
  }
  return out;
}

function darkTargets(parsed: ParsedTokensCss): Array<{ context: string; map: ReadonlyMap<string, string> }> {
  const out: Array<{ context: string; map: ReadonlyMap<string, string> }> = [];
  if (parsed.hasDarkMedia) out.push({ context: "dark-media", map: parsed.darkMediaMap });
  if (parsed.hasDarkSelector) out.push({ context: "dark-selector", map: parsed.darkSelectorMap });
  return out.length > 0 ? out : [{ context: "dark", map: new Map<string, string>() }];
}

function listMissingDark(doopDark: ReadonlyMap<string, string>, parsed: ParsedTokensCss): MissingToken[] {
  const out: MissingToken[] = [];
  const targets = darkTargets(parsed);
  for (const [name, value] of [...doopDark.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const resolvedDoop = resolveAliases(value, doopDark);
    const lightBase = parsed.lightBaseMap.get(name);
    const sameAsLight =
      lightBase !== undefined &&
      normalizeTokenValue(resolveAliases(lightBase, parsed.lightBaseMap)) === normalizeTokenValue(resolvedDoop);
    if (sameAsLight) continue;
    const reason = lightBase === undefined ? "missing_declaration" : "missing_dark_override";
    for (const target of targets) {
      if (!target.map.has(name)) out.push({ name, mode: "dark", context: target.context, value, reason });
    }
  }
  return out;
}

export function planTokenSync(css: string, snapshot: DoopSnapshot): SyncPlan {
  const parsed = parseTokensCss(css);
  const doop = buildDoopMaps(snapshot.tokens);
  const errors: SyncError[] = [];
  validateDoopValues("light", doop.light, errors);
  validateDoopValues("dark", doop.dark, errors);
  const edits: SyncEdit[] = [];
  const skippedAliases = new Set<string>();
  for (const decl of parsed.declarations) {
    considerDeclaration(decl, decl.mode === "light" ? doop.light : doop.dark, edits, errors, skippedAliases);
  }
  const codeOnly = parsed.allNames.filter((name) => !doop.names.has(name));
  const missingInCode = [...listMissingLight(doop.light, parsed), ...listMissingDark(doop.dark, parsed)];
  return { edits, errors, skippedAliases: [...skippedAliases].sort(), codeOnly, missingInCode };
}

function declSignature(css: string): string[] {
  return parseTokensCss(css).declarations.map((d) => `${d.source}:${d.mode}:${d.name}`);
}

export function applyTextEdits(source: string, edits: readonly SyncEdit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let prevStart = source.length;
  let next = source;
  for (const edit of sorted) {
    if (edit.start < 0 || edit.end < edit.start || edit.end > prevStart) {
      throw new Error(`Invalid or overlapping edit span for ${edit.name}`);
    }
    next = next.slice(0, edit.start) + edit.newValue + next.slice(edit.end);
    prevStart = edit.start;
  }
  const before = declSignature(source);
  const after = declSignature(next);
  if (before.length !== after.length || before.some((sig, idx) => sig !== after[idx])) {
    throw new Error("Refusing to write CSS: replacement altered stylesheet structure");
  }
  return next;
}
