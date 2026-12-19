import type { Disposable, ExtensionPoint, Logger } from "@madarch/plugin-api";

type Fields = Readonly<Record<string, unknown>>;
type RecordEntry = { message: string; fields: Fields };

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        /password|secret|token|authorization|api.?key/i.test(key) ? "[REDACTED]" : redact(item),
      ]),
    );
  }
  return value;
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
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    increment(name, amount = 1) {
      metrics.set(name, (metrics.get(name) ?? 0) + amount);
    },
    metric: (name) => metrics.get(name) ?? 0,
  };
}
