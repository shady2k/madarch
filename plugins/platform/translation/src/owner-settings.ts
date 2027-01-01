import { graphRow } from "@madarch/contract-graph";
import type { GraphCallContext } from "./call.ts";
import { sourceLanguage } from "./digest.ts";
import { canonicalLocale, isStr } from "./owner-codec.ts";

export function parseTranslationSettings(raw: unknown): { contentLanguage: string; translationLanguages: string[] } {
  const parsed = graphRow.safeParse(raw);
  if (!parsed.success || !isStr(parsed.data["contentLanguage"]))
    throw new Error("Invalid workspace translation settings");
  const languages = parsed.data["translationLanguages"] ?? [];
  if (!Array.isArray(languages) || !languages.every(isStr)) throw new Error("Invalid workspace translation settings");
  return { contentLanguage: parsed.data["contentLanguage"], translationLanguages: languages.map(canonicalLocale) };
}

export async function settingsOf(
  context: GraphCallContext | undefined,
  load: () => Promise<unknown>,
): Promise<{ sourceLang: string; translationLanguages: string[] }> {
  if (context?.sourceLang && context.translationLanguages)
    return {
      sourceLang: sourceLanguage(context.sourceLang),
      translationLanguages: context.translationLanguages.map(canonicalLocale),
    };
  const parsed = parseTranslationSettings(await load());
  return { sourceLang: sourceLanguage(parsed.contentLanguage), translationLanguages: parsed.translationLanguages };
}
