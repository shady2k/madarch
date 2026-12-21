import type { CssDeclaration } from "./css.ts";
import { parseTokensCss } from "./css.ts";
import { formatReplacementValue, isAliasValue, normalizeTokenValue, resolveAliases } from "./normalize.ts";
import type { DoopSnapshot, SnapshotToken, TokenMode } from "./types.ts";

export type SyncEdit = {
  name: string;
  mode: TokenMode;
  start: number;
  end: number;
  oldValue: string;
  newValue: string;
};

export type SyncPlan = {
  edits: SyncEdit[];
  skippedAliases: string[];
  codeOnly: string[];
  missingInCode: Array<{ name: string; mode: TokenMode; value: string }>;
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

function considerDeclaration(
  decl: CssDeclaration,
  doopMap: ReadonlyMap<string, string>,
  edits: SyncEdit[],
  skippedAliases: Set<string>,
): void {
  const doopRaw = doopMap.get(decl.name);
  if (doopRaw === undefined) return;
  if (isAliasValue(decl.value)) {
    skippedAliases.add(`${decl.mode}:${decl.name}`);
    return;
  }
  const resolvedDoop = resolveAliases(doopRaw, doopMap);
  if (normalizeTokenValue(resolvedDoop) === normalizeTokenValue(decl.value)) return;
  edits.push({
    name: decl.name,
    mode: decl.mode,
    start: decl.valueStart,
    end: decl.valueEnd,
    oldValue: decl.value,
    newValue: formatReplacementValue(decl.value, resolvedDoop),
  });
}

function listMissingInCode(
  doopMap: ReadonlyMap<string, string>,
  cssMap: ReadonlyMap<string, string>,
  mode: TokenMode,
): Array<{ name: string; mode: TokenMode; value: string }> {
  const out: Array<{ name: string; mode: TokenMode; value: string }> = [];
  for (const [name, value] of [...doopMap.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (!cssMap.has(name)) out.push({ name, mode, value });
  }
  return out;
}

export function planTokenSync(css: string, snapshot: DoopSnapshot): SyncPlan {
  const parsed = parseTokensCss(css);
  const doop = buildDoopMaps(snapshot.tokens);
  const edits: SyncEdit[] = [];
  const skippedAliases = new Set<string>();
  for (const decl of parsed.declarations) {
    considerDeclaration(decl, decl.mode === "light" ? doop.light : doop.dark, edits, skippedAliases);
  }
  const codeOnly = parsed.allNames.filter((name) => !doop.names.has(name));
  const missingInCode = [
    ...listMissingInCode(doop.light, parsed.lightMap, "light"),
    ...listMissingInCode(doop.dark, parsed.effectiveDarkMap, "dark"),
  ];
  return { edits, skippedAliases: [...skippedAliases].sort(), codeOnly, missingInCode };
}

export function applyTextEdits(source: string, edits: readonly SyncEdit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let next = source;
  for (const edit of sorted) next = next.slice(0, edit.start) + edit.newValue + next.slice(edit.end);
  return next;
}
