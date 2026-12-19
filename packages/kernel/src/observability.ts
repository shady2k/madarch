import type { Disposable, ExtensionPoint, Logger } from "@madarch/plugin-api";

type Fields = Readonly<Record<string, unknown>>;
type RecordEntry = { message: string; fields: Fields };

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
      Object.entries(fields).map(([key, item]) => [
        key,
        /password|passwd|passphrase|secret|token|authorization|api.?key|cookie|credential|private.?key/i.test(key)
          ? "[REDACTED]"
          : redact(item, active),
      ]),
    );
  } finally {
    active.delete(value);
  }
}

export function observability(): {
  logger(traceId: string, spanId: string): Logger;
  logs: ExtensionPoint<(entry: RecordEntry) => void>;
  increment(name: string, amount?: number): void;
  metric(name: string): number;
} {
  const listeners = new Set<(entry: RecordEntry) => void>();
  const metrics = new Map<string, number>();
  return {
    logger: (traceId, spanId) => ({
      log(message, fields = {}) {
        const safe = redact(fields) as Fields;
        for (const listener of listeners) listener({ message, fields: { ...safe, traceId, spanId } });
      },
    }),
    logs: {
      subscribe(listener): Disposable {
        const subscription = (entry: RecordEntry): void => {
          listener(entry);
        };
        listeners.add(subscription);
        return () => {
          listeners.delete(subscription);
        };
      },
    },
    increment(name, amount = 1) {
      metrics.set(name, (metrics.get(name) ?? 0) + amount);
    },
    metric: (name) => metrics.get(name) ?? 0,
  };
}
