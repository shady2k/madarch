import type { Audit } from "@madarch/contract-audit";
import type { ExtensionDeclaration, ServiceToken } from "@madarch/plugin-api";

export type EventPurpose = "system-initialization";

export interface EventLogEntry {
  /** Set by the producer. Omitted for ordinary events and unclassified history. */
  readonly purpose?: EventPurpose;
  /** Server-assigned intent/receipt group identifier for multi-fact semantic operations. */
  readonly groupId?: string;
  /** Explicit primary objective marker within a semantic event group. */
  readonly primary?: boolean;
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

export type EventLogListener = (entries: readonly EventLogEntry[], transaction: symbol) => Promise<void>;

interface EventLogAppender {
  append(entries: readonly EventLogEntry[], signal?: AbortSignal): Promise<void>;
  subscribe(listener: EventLogListener): () => void;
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

export const eventLogAppended = {
  slot: "event",
  id: "event.log.appended",
  eventVersion: "1.0.0",
  payloadSchema: { type: "object", additionalProperties: false, properties: {}, required: [] },
  description: "A new entry was appended to the event log",
  triggerable: false,
  locales: {
    en: { title: "Event log updated", description: "A new entry was appended to the event log" },
    ru: { title: "Журнал событий обновлён", description: "В журнал событий добавлена новая запись" },
  },
} as const;

export {
  errorEventResults,
  eventDefinitions,
  eventOperationCodes,
  eventPayload,
  eventResultCodes,
  isEventError,
  legacyReceiptSummary,
  projectEventPresentation,
  type EventOperationCode,
  type EventPresentation,
  type EventResultCode,
} from "./presentation.ts";
