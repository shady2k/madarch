import { defineOperation } from "@madarch/contract-operations";
import { createRequestId, record, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { LoadedObjectModel } from "./model.ts";
import { sha256Hex, type FieldTranslationEntry } from "./translation.ts";

interface WriteField {
  readonly value: string;
  readonly sourceVersion: number;
  readonly sourceDigest: string;
  readonly status: "fresh" | "stale";
  readonly sourceLang?: string;
}

interface TranslationWriteInput {
  readonly id: string;
  readonly locale: string;
  readonly requestId: string;
  readonly expectedSourceVersion: number;
  readonly expectedOverlayRevision: number;
  readonly fields: Readonly<Record<string, WriteField>>;
}

export const translationWriteOperation = (prefix: string) =>
  defineOperation<TranslationWriteInput, "committed" | "rolled_back" | undefined>(
    `${prefix}.translation.write`,
    (raw) => {
      const outcome = record(raw)?.outcome;
      return outcome === "committed" || outcome === "rolled_back" ? outcome : undefined;
    },
  );

const toWriteField = (e: FieldTranslationEntry): WriteField => ({
  value: e.value,
  sourceVersion: e.sourceVersion,
  sourceDigest: e.sourceDigest,
  status: e.status,
  ...(e.sourceLang ? { sourceLang: e.sourceLang } : {}),
});

async function entryForField(loaded: LoadedObjectModel, name: string, next: string): Promise<WriteField | undefined> {
  const prev = loaded.translation.rawEntries[name]?.value ?? "";
  const sourceText = loaded.rawEntity[name];
  if (next === prev || !next.trim() || typeof sourceText !== "string") return undefined;
  const contentLanguage = loaded.translation.contentLanguage;
  return {
    value: next,
    sourceVersion: Math.max(1, loaded.model.revision),
    sourceDigest: await sha256Hex(sourceText),
    status: "fresh",
    ...(contentLanguage ? { sourceLang: contentLanguage } : {}),
  };
}

export async function buildWritePayload(
  loaded: LoadedObjectModel,
  fields: readonly string[],
  draft: Readonly<Record<string, string>>,
) {
  const out: Record<string, WriteField> = {};
  for (const [k, v] of Object.entries(loaded.translation.rawEntries)) out[k] = toWriteField(v);
  let changed = false;
  for (const name of fields) {
    const entry = await entryForField(loaded, name, draft[name] ?? "");
    if (!entry) continue;
    out[name] = entry;
    changed = true;
  }
  return { fields: out, changed };
}

export async function sendManualTranslation(
  ctx: UiComponentContext,
  loaded: LoadedObjectModel,
  targetLang: string,
  fields: Readonly<Record<string, WriteField>>,
): Promise<string | null> {
  const input = {
    id: loaded.model.ref.id,
    locale: targetLang,
    requestId: createRequestId(),
    expectedSourceVersion: Math.max(1, loaded.model.revision),
    expectedOverlayRevision: loaded.translation.overlayRevision,
    fields,
  };
  const outcome = await translationWriteOperation(loaded.prefix).call(ctx, input, ctx.signal);
  if (outcome === "committed") return null;
  return outcome === "rolled_back" ? t("translation-conflict") : t("translation-failed");
}
