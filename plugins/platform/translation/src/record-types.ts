import type { GraphRow } from "@madarch/contract-graph";
import type { GraphCallContext } from "./call.ts";

export type LocaleTag = string;
export interface FieldTranslation {
  readonly lang: LocaleTag;
  readonly value: string;
  readonly sourceVersion: number;
  readonly sourceDigest: string;
  readonly status: "fresh" | "stale";
  readonly origin: "ai" | "manual";
  readonly updatedAt: string;
  readonly sourceLang?: LocaleTag;
}
export interface EntityTextRecord {
  readonly entityId: string;
  readonly sourceLang: LocaleTag;
  readonly sourceVersion: number;
  readonly fields: GraphRow;
  readonly translatableFields?: readonly string[];
  readonly translationLanguages?: readonly LocaleTag[];
}
export interface EntityTranslationRecord {
  readonly entityId: string;
  readonly lang: LocaleTag;
  readonly revision: number;
  readonly fields: Readonly<Record<string, FieldTranslation>>;
}
export interface TranslationWriteInput {
  readonly entityId: string;
  readonly lang: LocaleTag;
  readonly fields: Readonly<Record<string, FieldTranslation>>;
  readonly expectedRevision: number;
  readonly requestId?: string;
}
export type TranslationWriteResult =
  | { readonly applied: true; readonly revision: number }
  | { readonly applied: false; readonly current?: EntityTranslationRecord; readonly reason?: string };
export interface GraphTranslationPort {
  readRecord(
    entityId: string,
    context?: GraphCallContext,
  ): Promise<EntityTextRecord | undefined> | EntityTextRecord | undefined;
  readTranslations(
    entityId: string,
    lang: LocaleTag,
    context?: GraphCallContext,
  ): Promise<EntityTranslationRecord | undefined> | EntityTranslationRecord | undefined;
  writeTranslations(
    input: TranslationWriteInput,
    context?: GraphCallContext,
  ): Promise<TranslationWriteResult> | TranslationWriteResult;
}
