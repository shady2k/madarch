import { type GraphRow } from "@madarch/contract-graph";
import type { GraphCallContext } from "./call.ts";
import { sourceLanguage } from "./digest.ts";
import { canonicalLocale, isStr } from "./owner-codec.ts";

export function parseTranslationSettings(raw: GraphRow | undefined): {
  contentLanguage: string;
  translationLanguages: string[];
} {
  if (!isStr(raw?.["contentLanguage"])) throw new Error("Invalid workspace translation settings");
  const languages = raw["translationLanguages"] ?? [];
  if (!Array.isArray(languages) || !languages.every(isStr)) throw new Error("Invalid workspace translation settings");
  return { contentLanguage: raw["contentLanguage"], translationLanguages: languages.map(canonicalLocale) };
}

export async function settingsOf(
  context: GraphCallContext | undefined,
  load: () => Promise<GraphRow | undefined>,
): Promise<{ sourceLang: string; translationLanguages: string[] }> {
  if (context?.sourceLang && context.translationLanguages)
    return {
      sourceLang: sourceLanguage(context.sourceLang),
      translationLanguages: context.translationLanguages.map(canonicalLocale),
    };
  const parsed = parseTranslationSettings(await load());
  return { sourceLang: sourceLanguage(parsed.contentLanguage), translationLanguages: parsed.translationLanguages };
}
