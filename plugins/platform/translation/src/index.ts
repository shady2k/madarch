import { aiFor } from "@madarch/contract-ai";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { createAiTranslationPort } from "./ai-port.ts";
import { canonicalizeLocale, sha256Hex } from "./digest.ts";
import { createGlossary } from "./glossary.ts";
import { markEntityStale, readEntityForLang, saveManualFieldEdit } from "./graph-state.ts";
import { createOwnerTranslationOps } from "./owner-ops.ts";
import { createTranslationRunOp } from "./owner-run.ts";
import { createOwnerGraphPort } from "./owner-port.ts";
import { translateEntityRecord } from "./graph-translate.ts";
import type {
  Glossary,
  GraphTranslationPort,
  TranslationAiPort,
  TranslationOptions,
  TranslationService,
} from "./types.ts";
import { resolveUiMessage, translateUiCatalog } from "./ui-translate.ts";
import { extractPlaceholders, requiredPluralCategories } from "./validate.ts";

export const translation: ServiceToken<TranslationService> = {
  name: "translation",
  version: "1.0.0",
  contract: {
    controls: {
      ownerOperations: { 0: ["read", "apply"] },
      translateUi: { 1: "signal" },
      translateRecord: { 1: "signal" },
    },
  },
};

function resolveGlossary(glossary: TranslationOptions["glossary"]): Glossary {
  if (!glossary) return createGlossary();
  return Array.isArray(glossary) ? createGlossary(glossary) : (glossary as Glossary);
}

function createTranslationService(
  options: TranslationOptions,
  ai: TranslationAiPort,
  graph?: GraphTranslationPort,
): TranslationService {
  const glossary = resolveGlossary(options.glossary);
  const now = options.now ?? (() => new Date().toISOString());
  const uiDeps = { ai, glossary, now, ...(options.uiOverlay ? { uiOverlay: options.uiOverlay } : {}) };
  const graphDeps = { ai, glossary, now, ...(graph ? { graph } : {}) };
  const service: TranslationService = {
    glossary,
    translateUi: (input, signal) => translateUiCatalog(uiDeps, input, signal),
    resolveUiMessage: (lang, key, fallback) => resolveUiMessage(options.uiOverlay, lang, key, fallback),
    translateRecord: (input, signal, context) => translateEntityRecord(graphDeps, input, signal, context),
    markStale: (entityId, langs, context) => markEntityStale(graphDeps, entityId, langs, context),
    saveManualEdit: (input, context) => saveManualFieldEdit(graphDeps, input, context),
    readRecordForLang: (entityId, lang, context) => readEntityForLang(graphDeps, entityId, lang, context),
    canonicalizeLocale,
    requiredPluralCategories,
    extractPlaceholders,
    sha256Hex,
    ownerOperations: (backend, prefixes) => [
      ...prefixes.map((prefix) => ({
        owner: prefix,
        operations: createOwnerTranslationOps(prefix, backend),
      })),
      { owner: "translation", operations: [createTranslationRunOp(service, backend)] },
    ],
  };
  return service;
}

export function createTranslation(
  options: TranslationOptions | (Omit<TranslationOptions, "ai"> & { readonly aiConsumerId: string }),
): Plugin {
  const aiConsumerId = "aiConsumerId" in options ? options.aiConsumerId : undefined;
  const aiToken = aiConsumerId ? aiFor(aiConsumerId) : undefined;
  return {
    manifest: {
      version: "0.1.0",
      id: "translation",
      requires: [],
      optional: [...(aiToken ? [aiToken] : []), ...(options.operations ? [options.operations] : [])],
      provides: [translation],
    },
    setup(context) {
      const ai = "ai" in options ? options.ai : createAiTranslationPort(aiToken ? context.get(aiToken) : undefined);
      const operations = options.operations;
      const graph = options.graph ?? (operations ? createOwnerGraphPort(() => context.get(operations)) : undefined);
      context.provide(translation, createTranslationService({ ...options, ai }, ai, graph));
    },
  };
}
