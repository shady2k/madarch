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

function compareModeTokens(
  mode: TokenMode,
  doopMap: ReadonlyMap<string, string>,
  cssMap: ReadonlyMap<string, string>,
  changed: TokenDriftItem[],
  missingInCode: TokenDriftItem[],
): number {
  let matched = 0;
  for (const [name, doopRaw] of [...doopMap.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const codeRaw = cssMap.get(name);
    const normalizedDoop = normalizeTokenValue(resolveAliases(doopRaw, doopMap));
    if (codeRaw === undefined) {
      missingInCode.push({
        name,
        mode,
        kind: "missing_in_code",
        doopValue: doopRaw,
        codeValue: null,
        normalizedDoop,
        normalizedCode: null,
      });
      continue;
    }
    const normalizedCode = normalizeTokenValue(resolveAliases(codeRaw, cssMap));
    if (normalizedDoop === normalizedCode) matched += 1;
    else {
      changed.push({
        name,
        mode,
        kind: "changed",
        doopValue: doopRaw,
        codeValue: codeRaw,
        normalizedDoop,
        normalizedCode,
      });
    }
  }
  return matched;
}

function findDarkBlockMismatches(parsed: ParsedTokensCss): TokenDriftItem[] {
  const out: TokenDriftItem[] = [];
  for (const [name, mediaVal] of [...parsed.darkMediaMap.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const selVal = parsed.darkSelectorMap.get(name);
    if (selVal === undefined) continue;
    const normMedia = normalizeTokenValue(resolveAliases(mediaVal, parsed.effectiveDarkMap));
    const normSel = normalizeTokenValue(resolveAliases(selVal, parsed.effectiveDarkMap));
    if (normMedia === normSel) continue;
    out.push({
      name,
      mode: "dark",
      kind: "dark_block_mismatch",
      doopValue: mediaVal,
      codeValue: selVal,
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
    compareModeTokens("light", doop.light, parsed.lightMap, changed, missingInCode) +
    compareModeTokens("dark", doop.dark, parsed.effectiveDarkMap, changed, missingInCode);
  const darkBlockMismatches = findDarkBlockMismatches(parsed);
  const codeOnly = parsed.allNames.filter((name) => !doop.names.has(name));
  const components = bucketComponents(snapshot, manifest, pluginsDir);
  const driftCounts = [
    changed.length,
    missingInCode.length,
    darkBlockMismatches.length,
    components.legacyV1.length,
    components.unlinked.length,
    components.missingPluginTargets.length,
    components.missingInSnapshot.length,
    components.revisionMismatches.length,
    components.unlinkedPlugins.length,
  ];
  return {
    hasDrift: driftCounts.some((count) => count > 0),
    canvasId: snapshot.canvasId ?? manifest.canvasId,
    tokens: { matched, changed, missingInCode, darkBlockMismatches, codeOnly },
    components,
  };
}
