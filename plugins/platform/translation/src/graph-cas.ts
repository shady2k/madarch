import type { EntityTranslationRecord, FieldTranslation } from "./types.ts";

export function currentFields(current?: EntityTranslationRecord): Record<string, FieldTranslation> {
  return current ? current.fields : {};
}
export function currentRevision(current?: EntityTranslationRecord): number {
  return current ? current.revision : 0;
}
export function rejectionReason(res: {
  readonly reason?: string;
  readonly current?: EntityTranslationRecord;
}): string | undefined {
  const reason = res.reason ? res.reason : "overlay";
  if (!res.current) return reason;
  if (reason !== "overlay") return reason;
  return undefined;
}
