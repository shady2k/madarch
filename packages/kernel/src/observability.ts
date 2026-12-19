import type { Disposable, ExtensionPoint, Logger } from "@madarch/plugin-api";

type Fields = Readonly<Record<string, unknown>>;
type RecordEntry = { message: string; fields: Fields };
type LogListener = (entry: RecordEntry) => void | Promise<void>;

const MAX_RECORDS = 1000;
const SECRET_KEY = /password|passwd|passphrase|secret|token|authorization|api.?key|cookie|credential|private.?key/i;

function preserve(value: object): boolean {
  return value instanceof Date || value instanceof RegExp;
}
function redact(value: unknown, active = new WeakSet()): unknown {
  if (!value || typeof value !== "object") return value;
  if (active.has(value)) return "[Circular]";
  if (preserve(value)) return value;
  active.add(value);
  try {
    if (Array.isArray(value)) return value.map((item: unknown) => redact(item, active));
    const fields = value instanceof Error ? Object.assign({ name: value.name, message: value.message }, value) : value;
    return Object.fromEntries(
      Object.entries(fields).map(([key, item]) => [key, SECRET_KEY.test(key) ? "[REDACTED]" : redact(item, active)]),
    );
  } finally {
    active.delete(value);
  }
}
function deliver(listener: LogListener, entry: RecordEntry, onFailure: () => void): void {
  try {
    const result = listener(entry);
    if (result && typeof result.then === "function") void Promise.resolve(result).catch(onFailure);
  } catch {
    onFailure();
  }
}
function appendRecord(journal: RecordEntry[], entry: RecordEntry, onDrop: () => void): void {
  if (journal.length >= MAX_RECORDS) {
    journal.shift();
    onDrop();
  }
  journal.push(entry);
}
function subscribe(listeners: Set<LogListener>, listener: LogListener): Disposable {
  const subscription: LogListener = (entry) => listener(entry);
  listeners.add(subscription);
  return () => {
    listeners.delete(subscription);
  };
}

export function observability(): {
  emit(message: string, fields?: Fields): void;
  records(): readonly RecordEntry[];
  logger(traceId: string, spanId: string): Logger;
  logs: ExtensionPoint<LogListener>;
  increment(name: string, amount?: number): void;
  metric(name: string): number;
} {
  const listeners = new Set<LogListener>();
  const metrics = new Map<string, number>();
  const journal: RecordEntry[] = [];
  const increment = (name: string, amount = 1): void => {
    metrics.set(name, (metrics.get(name) ?? 0) + amount);
  };
  const onFailure = (): void => {
    increment("observability.subscriber_failure");
  };
  const onDrop = (): void => {
    increment("observability.journal_dropped");
  };
  const emit = (message: string, fields: Fields = {}): void => {
    const entry: RecordEntry = { message, fields: redact(fields) as Fields };
    appendRecord(journal, entry, onDrop);
    for (const listener of [...listeners]) deliver(listener, entry, onFailure);
  };
  return {
    emit,
    records: () => [...journal],
    logger: (traceId, spanId) => ({
      log(message, fields = {}) {
        emit(message, { ...fields, traceId, spanId });
      },
    }),
    logs: { subscribe: (listener) => subscribe(listeners, listener) },
    increment,
    metric: (name) => metrics.get(name) ?? 0,
  };
}
export type Observability = ReturnType<typeof observability>;
