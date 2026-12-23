import { aiFor } from "@madarch/contract-ai";
import type { Plugin } from "@madarch/plugin-api";
import { createAiTranslationPort } from "./ai-port.ts";
import { canonicalizeLocale, sha256Hex } from "./digest.ts";
import { createGlossary } from "./glossary.ts";
import { markEntityStale, readEntityForLang, saveManualFieldEdit } from "./graph-state.ts";
import { createOwnerTranslationOps } from "./owner-ops.ts";
import { translation } from "./owner-register.ts";
import { translateEntityRecord } from "./graph-translate.ts";
import type { Glossary, TranslationAiPort, TranslationOptions, TranslationService } from "./types.ts";
import { resolveUiMessage, translateUiCatalog } from "./ui-translate.ts";
import { extractPlaceholders, requiredPluralCategories } from "./validate.ts";

export { createOwnerTranslations, translation } from "./owner-register.ts";

function resolveGlossary(glossary: TranslationOptions["glossary"]): Glossary {
  if (!glossary) return createGlossary();
  return Array.isArray(glossary) ? createGlossary(glossary) : (glossary as Glossary);
}

function createTranslationService(options: TranslationOptions, ai: TranslationAiPort): TranslationService {
  const glossary = resolveGlossary(options.glossary);
  const now = options.now ?? (() => new Date().toISOString());
  const uiDeps = { ai, glossary, now, ...(options.uiOverlay ? { uiOverlay: options.uiOverlay } : {}) };
  const graphDeps = { ai, glossary, now, ...(options.graph ? { graph: options.graph } : {}) };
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
    ownerOperations: (backend, prefixes) =>
      prefixes.map((prefix) => ({ owner: prefix, operations: createOwnerTranslationOps(prefix, backend) })),
  };
}

export function createTranslation(
  options: TranslationOptions | (Omit<TranslationOptions, "ai"> & { readonly aiConsumerId: string }),
): Plugin {
  const aiConsumerId = "aiConsumerId" in options ? options.aiConsumerId : undefined;
  const aiToken = aiConsumerId ? aiFor(aiConsumerId) : undefined;
  return {
    manifest: {
      id: "translation",
      description: "AI-backed UI overlay and graph field translation with glossary and validation",
      requires: [],
      optional: aiToken ? [aiToken.name] : [],
      provides: [translation.name],
    },
    setup(context) {
      const ai = "ai" in options ? options.ai : createAiTranslationPort(aiToken ? context.get(aiToken) : undefined);
      context.provide(translation, createTranslationService({ ...options, ai }, ai));
    },
  };
}
