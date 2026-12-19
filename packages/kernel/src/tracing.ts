import { AsyncLocalStorage } from "node:async_hooks";
import type { Logger } from "@madarch/plugin-api";
import type { Observability } from "./observability.ts";

type Fields = Readonly<Record<string, unknown>>;
type SpanContext = { readonly traceId: string; readonly spanId: string; readonly parentSpanId?: string };
type SpanEnv = { readonly storage: AsyncLocalStorage<SpanContext>; readonly telemetry: Observability };
type RunSpan = <T>(name: string, fn: () => T, meta?: Fields) => T;

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}
function isWrappableObject(value: unknown): value is object {
  const skip = value instanceof Date || value instanceof RegExp || value instanceof Promise;
  return typeof value === "object" && value !== null && !Array.isArray(value) && !skip;
}
function wrapObject<T extends object>(target: T, plugin: string, service: string, run: RunSpan): T {
  const cache = new Map<PropertyKey, unknown>();
  return new Proxy(target, {
    get(obj, prop) {
      const desc = Reflect.getOwnPropertyDescriptor(obj, prop);
      if (desc && !desc.configurable && !desc.writable) return Reflect.get(obj, prop, obj) as unknown;
      const raw: unknown = Reflect.get(obj, prop, obj);
      if (typeof raw !== "function" || prop === "then") return raw;
      let wrapped = cache.get(prop);
      if (!wrapped) {
        const fn = raw as (...args: unknown[]) => unknown;
        const method = String(prop);
        wrapped = (...args: unknown[]) =>
          run(`${service}.${method}`, () => fn.apply(obj, args), { plugin, service, method });
        cache.set(prop, wrapped);
      }
      return wrapped;
    },
  });
}
function wrapValue<T>(plugin: string, service: string, value: T, run: RunSpan): T {
  if (typeof value === "function") {
    const fn = value as (...args: unknown[]) => unknown;
    return new Proxy(fn, {
      apply: (t, thisArg: unknown, args: unknown[]) => run(service, () => t.apply(thisArg, args), { plugin, service }),
    }) as unknown as T;
  }
  return isWrappableObject(value) ? wrapObject(value, plugin, service, run) : value;
}
function makeSpan(parent: SpanContext | undefined, name: string, meta: Fields): { span: SpanContext; base: Fields } {
  const traceId = parent?.traceId ?? crypto.randomUUID();
  const spanId = crypto.randomUUID();
  const parentSpanId = parent?.spanId;
  const span: SpanContext = parentSpanId ? { traceId, spanId, parentSpanId } : { traceId, spanId };
  return { span, base: { ...meta, span: name, traceId, spanId, ...(parentSpanId ? { parentSpanId } : {}) } };
}
function executeSpan<T>(env: SpanEnv, name: string, fn: () => T, meta: Fields): T {
  const { span, base } = makeSpan(env.storage.getStore(), name, meta);
  const start = performance.now();
  env.telemetry.emit("span.start", base);
  const finish = (status: "ok" | "error", error?: unknown): void => {
    const end = { ...base, status, durationMs: performance.now() - start };
    env.telemetry.emit("span.end", error === undefined ? end : { ...end, error });
  };
  try {
    const result = env.storage.run(span, fn);
    if (!isPromiseLike(result)) {
      finish("ok");
      return result;
    }
    return result.then(
      (value) => (finish("ok"), value),
      (error: unknown) => {
        finish("error", error);
        throw error;
      },
    ) as unknown as T;
  } catch (error: unknown) {
    finish("error", error);
    throw error;
  }
}

export function createTracing(telemetry: Observability): {
  withSpan<T>(name: string, fn: () => T | Promise<T>, meta?: Fields): Promise<T>;
  wrapService<T>(plugin: string, service: string, value: T): T;
  loggerFor(plugin: string): Logger;
} {
  const env: SpanEnv = { storage: new AsyncLocalStorage<SpanContext>(), telemetry };
  const runSpan: RunSpan = <T>(name: string, fn: () => T, meta: Fields = {}): T => executeSpan(env, name, fn, meta);
  return {
    async withSpan<T>(name: string, fn: () => T | Promise<T>, meta?: Fields): Promise<T> {
      return await runSpan(name, fn, meta);
    },
    wrapService: <T>(plugin: string, service: string, value: T): T => wrapValue(plugin, service, value, runSpan),
    loggerFor: (plugin: string): Logger => ({
      log(message, fields = {}) {
        const s = env.storage.getStore();
        const extra = s?.parentSpanId ? { parentSpanId: s.parentSpanId } : {};
        telemetry.emit(message, {
          ...fields,
          plugin,
          traceId: s?.traceId ?? "none",
          spanId: s?.spanId ?? "none",
          ...extra,
        });
      },
    }),
  };
}
export type Tracer = ReturnType<typeof createTracing>;
