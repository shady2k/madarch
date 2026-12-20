import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { canonicalizeLocale, sha256Hex } from "./digest.ts";
import { createGlossary } from "./glossary.ts";
import { markEntityStale, readEntityForLang, saveManualFieldEdit } from "./graph-state.ts";
import { translateEntityRecord } from "./graph-translate.ts";
import type { Glossary, TranslationOptions, TranslationService } from "./types.ts";
import { resolveUiMessage, translateUiCatalog } from "./ui-translate.ts";
import { extractPlaceholders, requiredPluralCategories } from "./validate.ts";

export const translation: ServiceToken<TranslationService> = { name: "translation", version: "1.0.0" };

function resolveGlossary(glossary: TranslationOptions["glossary"]): Glossary {
  if (!glossary) return createGlossary();
  return Array.isArray(glossary) ? createGlossary(glossary) : (glossary as Glossary);
}

function createTranslationService(options: TranslationOptions): TranslationService {
  const glossary = resolveGlossary(options.glossary);
  const now = options.now ?? (() => new Date().toISOString());
  const uiDeps = { ai: options.ai, glossary, now, ...(options.uiOverlay ? { uiOverlay: options.uiOverlay } : {}) };
  const graphDeps = { ai: options.ai, glossary, now, ...(options.graph ? { graph: options.graph } : {}) };
  return {
    glossary,
    translateUi: (input, signal) => translateUiCatalog(uiDeps, input, signal),
    resolveUiMessage: (lang, key, fallback) => resolveUiMessage(options.uiOverlay, lang, key, fallback),
    translateRecord: (input, signal) => translateEntityRecord(graphDeps, input, signal),
    markStale: (entityId, langs) => markEntityStale(graphDeps, entityId, langs),
    saveManualEdit: (input) => saveManualFieldEdit(graphDeps, input),
    readRecordForLang: (entityId, lang) => readEntityForLang(graphDeps, entityId, lang),
    canonicalizeLocale,
    requiredPluralCategories,
    extractPlaceholders,
    sha256Hex,
  };
}

export function createTranslation(options: TranslationOptions): Plugin {
  const service = createTranslationService(options);
  return {
    manifest: {
      id: "translation",
      description: "AI-backed UI overlay and graph field translation with glossary and validation",
      requires: [],
      provides: [translation.name],
    },
    setup(context) {
      context.provide(translation, service);
    },
  };
}
