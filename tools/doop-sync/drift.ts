import type { ComponentDrift } from "./components.ts";
import { bucketComponents } from "./components.ts";
import type { ParsedTokensCss } from "./css.ts";
import { parseTokensCss } from "./css.ts";
import { normalizeTokenValue, resolveAliases } from "./normalize.ts";
import { buildDoopMaps } from "./sync.ts";
import type { DoopManifest, DoopSnapshot, TokenMode } from "./types.ts";

export type TokenDriftItem = {
  name: string;
  mode: TokenMode;
  kind: "changed" | "missing_in_code" | "dark_block_mismatch";
  context?: string | undefined;
  doopValue: string | null;
  codeValue: string | null;
  normalizedDoop: string | null;
  normalizedCode: string | null;
};

export type DriftReport = {
  hasDrift: boolean;
  canvasId: string;
  tokens: {
    matched: number;
    changed: TokenDriftItem[];
    missingInCode: TokenDriftItem[];
    darkBlockMismatches: TokenDriftItem[];
    codeOnly: string[];
  };
  components: ComponentDrift;
};

type ModeContext = { label: string; map: ReadonlyMap<string, string> };

function lightContexts(parsed: ParsedTokensCss): ModeContext[] {
  const base: ModeContext = { label: "light-base", map: parsed.lightBaseMap };
  return parsed.hasLightSelector ? [base, { label: "light-selector", map: parsed.effectiveLightMap }] : [base];
}

function darkContexts(parsed: ParsedTokensCss): ModeContext[] {
  const out: ModeContext[] = [];
  if (parsed.hasDarkMedia) out.push({ label: "dark-media", map: parsed.effectiveDarkMediaMap });
  if (parsed.hasDarkSelector) out.push({ label: "dark-selector", map: parsed.effectiveDarkSelectorMap });
  return out.length > 0 ? out : [{ label: "light-base", map: parsed.lightBaseMap }];
}

const mkItem = (
  base: Pick<TokenDriftItem, "name" | "mode" | "context" | "doopValue" | "normalizedDoop">,
  kind: "changed" | "missing_in_code",
  codeValue: string | null,
  normalizedCode: string | null,
): TokenDriftItem => ({ ...base, kind, codeValue, normalizedCode });

function checkTokenAcrossContexts(
  mode: TokenMode,
  name: string,
  doopRaw: string,
  normalizedDoop: string,
  contexts: readonly ModeContext[],
  changed: TokenDriftItem[],
  missingInCode: TokenDriftItem[],
): boolean {
  let allMatch = true;
  for (const ctx of contexts) {
    const codeRaw = ctx.map.get(name);
    const base = { name, mode, context: ctx.label, doopValue: doopRaw, normalizedDoop };
    if (codeRaw === undefined) {
      allMatch = false;
      missingInCode.push(mkItem(base, "missing_in_code", null, null));
      continue;
    }
    const normalizedCode = normalizeTokenValue(resolveAliases(codeRaw, ctx.map));
    if (normalizedCode === normalizedDoop) continue;
    allMatch = false;
    changed.push(mkItem(base, "changed", codeRaw, normalizedCode));
  }
  return allMatch;
}

function compareModeTokens(
  mode: TokenMode,
  doopMap: ReadonlyMap<string, string>,
  contexts: readonly ModeContext[],
  changed: TokenDriftItem[],
  missingInCode: TokenDriftItem[],
): number {
  let matched = 0;
  for (const [name, doopRaw] of [...doopMap.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const normalizedDoop = normalizeTokenValue(resolveAliases(doopRaw, doopMap));
    if (checkTokenAcrossContexts(mode, name, doopRaw, normalizedDoop, contexts, changed, missingInCode)) matched += 1;
  }
  return matched;
}

function resolveOptional(value: string | undefined, map: ReadonlyMap<string, string>): string | null {
  return value === undefined ? null : normalizeTokenValue(resolveAliases(value, map));
}

function findDarkBlockMismatches(parsed: ParsedTokensCss): TokenDriftItem[] {
  if (!parsed.hasDarkMedia || !parsed.hasDarkSelector) return [];
  const keys = [...new Set([...parsed.darkMediaMap.keys(), ...parsed.darkSelectorMap.keys()])].sort();
  const out: TokenDriftItem[] = [];
  for (const name of keys) {
    const mediaVal = parsed.effectiveDarkMediaMap.get(name);
    const selVal = parsed.effectiveDarkSelectorMap.get(name);
    const normMedia = resolveOptional(mediaVal, parsed.effectiveDarkMediaMap);
    const normSel = resolveOptional(selVal, parsed.effectiveDarkSelectorMap);
    if (normMedia === normSel) continue;
    out.push({
      name,
      mode: "dark",
      kind: "dark_block_mismatch",
      doopValue: mediaVal ?? null,
      codeValue: selVal ?? null,
      normalizedDoop: normMedia,
      normalizedCode: normSel,
    });
  }
  return out;
}

export function buildDriftReport(
  css: string,
  snapshot: DoopSnapshot,
  manifest: DoopManifest,
  pluginsDir: string,
): DriftReport {
  const parsed = parseTokensCss(css);
  const doop = buildDoopMaps(snapshot.tokens);
  const changed: TokenDriftItem[] = [];
  const missingInCode: TokenDriftItem[] = [];
  const matched =
    compareModeTokens("light", doop.light, lightContexts(parsed), changed, missingInCode) +
    compareModeTokens("dark", doop.dark, darkContexts(parsed), changed, missingInCode);
  const darkBlockMismatches = findDarkBlockMismatches(parsed);
  const codeOnly = parsed.allNames.filter((name) => !doop.names.has(name));
  const components = bucketComponents(snapshot, manifest, pluginsDir);
  const driftCounts = [
    changed.length,
    missingInCode.length,
    darkBlockMismatches.length,
    components.legacyV1.length,
    components.unlinked.length,
    components.duplicateBindings.length,
    components.missingPluginTargets.length,
    components.missingInSnapshot.length,
    components.revisionMismatches.length,
    components.revisionWarnings.length,
    components.unlinkedPlugins.length,
  ];
  return {
    hasDrift: driftCounts.some((count) => count > 0),
    canvasId: snapshot.canvasId,
    tokens: { matched, changed, missingInCode, darkBlockMismatches, codeOnly },
    components,
  };
}
