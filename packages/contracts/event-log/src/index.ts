import type { Audit } from "@madarch/contract-audit";
import type { ExtensionDeclaration, ServiceToken } from "@madarch/plugin-api";

export interface EventLogEntry {
  readonly id: string;
  readonly workspaceId: string;
  readonly topic: string;
  readonly entityType?: string;
  readonly entityId?: string;
  /** Legacy rows only. */
  readonly actor?: string;
  readonly audit?: Audit;
  readonly summary?: string;
  readonly payload: unknown;
  readonly occurredAt: string;
}

interface EventLogAppender {
  append(entries: readonly EventLogEntry[], signal?: AbortSignal): Promise<void>;
}

export const eventLog: ServiceToken<EventLogAppender> = { name: "eventLog", version: "1.0.0" };

export function localizedEvent(
  id: string,
  dictionaries: Readonly<Record<string, Readonly<Record<string, string>>>>,
  triggerable = true,
): ExtensionDeclaration {
  const locales = Object.fromEntries(
    Object.entries(dictionaries).map(([lang, labels]) => [
      lang,
      { title: labels[`${id}.title`] ?? "", description: labels[`${id}.description`] ?? "" },
    ]),
  );
  return Object.freeze({ slot: "event", id, description: locales.en?.description ?? "", locales, triggerable });
}
