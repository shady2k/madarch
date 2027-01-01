import type { Disposable, Logger } from "@madarch/plugin-api";

export type KernelValue =
  | string
  | number
  | boolean
  | bigint
  | null
  | undefined
  | Date
  | RegExp
  | Error
  | readonly KernelValue[]
  | { readonly [key: string]: KernelValue };
type Fields = Readonly<Record<string, KernelValue>>;
type RecordEntry = { message: string; fields: Fields };
type LogListener = (entry: RecordEntry) => void | Promise<void>;

const MAX_RECORDS = 1000;
const SECRET_KEY = /password|passwd|passphrase|secret|token|authorization|api.?key|cookie|credential|private.?key/i;

const isLeaf = (value: object): boolean => value instanceof Date || value instanceof RegExp;
function cloneValue(value: KernelValue): KernelValue {
  if (!value || typeof value !== "object") return value;
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof RegExp) return new RegExp(value.source, value.flags);
  if (Array.isArray(value)) return value.map(cloneValue);
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cloneValue(v as KernelValue)]));
}
function snapshot(entry: RecordEntry): RecordEntry {
  return { message: entry.message, fields: cloneValue(entry.fields) as Fields };
}
function redact(value: KernelValue, active = new WeakSet()): KernelValue {
  if (!value || typeof value !== "object") return value;
  if (active.has(value)) return "[Circular]";
  if (isLeaf(value)) return cloneValue(value);
  active.add(value);
  try {
    if (Array.isArray(value)) return value.map((item: KernelValue) => redact(item, active));
    const fields = value instanceof Error ? Object.assign({ name: value.name, message: value.message }, value) : value;
    return Object.fromEntries(
      Object.entries(fields).map(([key, item]) => [
        key,
        SECRET_KEY.test(key) ? "[REDACTED]" : redact(item as KernelValue, active),
      ]),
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
function subscribe(
  listeners: Map<LogListener, () => boolean>,
  listener: LogListener,
  active: () => boolean,
): Disposable {
  const subscription: LogListener = (entry) => listener(entry);
  listeners.set(subscription, active);
  return () => {
    listeners.delete(subscription);
  };
}

export function observability() {
  const listeners = new Map<LogListener, () => boolean>();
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
    for (const [listener, active] of [...listeners])
      if (listeners.has(listener) && active()) deliver(listener, snapshot(entry), onFailure);
  };
  return {
    emit,
    records: () => journal.map(snapshot),
    logger: (traceId: string, spanId: string): Logger => ({
      log(message, fields = {}) {
        emit(message, { ...(fields as Fields), traceId, spanId });
      },
    }),
    logs: { subscribe: (listener: LogListener) => subscribe(listeners, listener, () => true) },
    subscribeWhen: (listener: LogListener, active: () => boolean) => subscribe(listeners, listener, active),
    increment,
    metric: (name: string) => metrics.get(name) ?? 0,
  };
}
export type Observability = ReturnType<typeof observability>;
