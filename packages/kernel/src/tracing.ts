import { AsyncLocalStorage } from "node:async_hooks";
import type { Logger } from "@madarch/plugin-api";
import type { Observability } from "./observability.ts";

type Fields = Readonly<Record<string, unknown>>;
type SpanContext = { readonly traceId: string; readonly spanId: string; readonly parentSpanId?: string };
type Telemetry = Pick<Observability, "emit" | "increment" | "logger">;
type SpanEnv = { readonly storage: AsyncLocalStorage<SpanContext>; readonly telemetry: Telemetry };
type RunSpan = <T>(name: string, fn: () => T, meta?: Fields) => T;

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return false;
  return typeof (value as { then?: unknown }).then === "function";
}
function isWrappableObject(value: unknown): value is object {
  const skip = value instanceof Date || value instanceof RegExp || value instanceof Promise;
  return typeof value === "object" && value !== null && !Array.isArray(value) && !skip;
}
function freezeHost<T extends object>(target: T, descOf: (prop: PropertyKey) => PropertyDescriptor | undefined): T {
  const host = Object.create(Reflect.getPrototypeOf(target)) as T;
  for (const key of Reflect.ownKeys(target)) {
    const desc = descOf(key);
    if (desc) Object.defineProperty(host, key, desc);
  }
  return Object.freeze(host);
}
function wrapObject<T extends object>(target: T, plugin: string, service: string, run: RunSpan): T {
  const cache = new Map<PropertyKey, { raw: unknown; wrapped: unknown }>();
  const wrapMethod = (prop: PropertyKey, raw: unknown): unknown => {
    if (typeof raw !== "function" || prop === "then") return raw;
    const cached = cache.get(prop);
    if (cached?.raw === raw) return cached.wrapped;
    const method = String(prop);
    const fn = raw as (...args: unknown[]) => unknown;
    const wrapped = (...args: unknown[]) =>
      run(`${service}.${method}`, () => fn.apply(target, args), { plugin, service, method });
    cache.set(prop, { raw, wrapped });
    return wrapped;
  };
  const descOf = (prop: PropertyKey): PropertyDescriptor | undefined => {
    const desc = Reflect.getOwnPropertyDescriptor(target, prop);
    return desc && "value" in desc ? { ...desc, value: wrapMethod(prop, desc.value) } : desc;
  };
  const host = Object.isFrozen(target) ? freezeHost(target, descOf) : ({} as T);
  return new Proxy(host, {
    get: (_h, prop) => wrapMethod(prop, Reflect.get(target, prop, target)),
    set: (_h, prop, value) => Reflect.set(target, prop, value, target),
    has: (_h, prop) => Reflect.has(target, prop),
    ownKeys: () => Reflect.ownKeys(target),
    getPrototypeOf: () => Reflect.getPrototypeOf(target),
    getOwnPropertyDescriptor(_h, prop) {
      if (Object.isFrozen(host)) return Reflect.getOwnPropertyDescriptor(host, prop);
      const desc = descOf(prop);
      return desc ? { ...desc, configurable: true } : undefined;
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
  const span: SpanContext = {
    traceId: parent?.traceId ?? crypto.randomUUID(),
    spanId: crypto.randomUUID(),
    ...(parent ? { parentSpanId: parent.spanId } : {}),
  };
  return { span, base: { ...meta, span: name, ...span } };
}
function safeRead(read: () => unknown): unknown {
  try {
    return read();
  } catch {
    return undefined;
  }
}
function errorMeta(error: unknown): Fields {
  if (safeRead(() => error instanceof Error) !== true) return { errorType: typeof error };
  const rawName = safeRead(() => (error as { name?: unknown }).name);
  const errorType = typeof rawName === "string" && rawName.length > 0 ? rawName : "Error";
  const code = safeRead(() => (error as { code?: unknown }).code);
  return typeof code === "string" || typeof code === "number" ? { errorType, errorCode: String(code) } : { errorType };
}
function executeSpan<T>(env: SpanEnv, name: string, fn: () => T, meta: Fields): T {
  const { span, base } = makeSpan(env.storage.getStore(), name, meta);
  const start = performance.now();
  env.telemetry.emit("span.start", base);
  const finish = (status: "ok" | "error", error?: unknown): void => {
    const end = { ...base, status, durationMs: performance.now() - start };
    env.telemetry.emit("span.end", status === "ok" ? end : { ...end, ...errorMeta(error) });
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
export function createTracing(telemetry: SpanEnv["telemetry"]) {
  const env: SpanEnv = { storage: new AsyncLocalStorage<SpanContext>(), telemetry };
  const runSpan: RunSpan = <T>(name: string, fn: () => T, meta: Fields = {}): T => executeSpan(env, name, fn, meta);
  return {
    async withSpan<T>(name: string, fn: () => T | Promise<T>, meta?: Fields): Promise<T> {
      return await runSpan(name, fn, meta);
    },
    wrapService: <T>(plugin: string, service: string, value: T): T => wrapValue(plugin, service, value, runSpan),
    loggerFor: (plugin: string): Logger => ({
      log(message, fields = {}) {
        const ctx = env.storage.getStore() ?? { traceId: "none", spanId: "none" };
        telemetry.emit(message, { ...fields, plugin, ...ctx });
      },
    }),
  };
}
export type Tracer = ReturnType<typeof createTracing>;
