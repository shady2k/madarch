import { AsyncLocalStorage } from "node:async_hooks";
import type { Logger, ServiceCall, ServiceToken } from "@madarch/plugin-api";
import type { KernelValue, Observability } from "./observability.ts";

type Fields = Readonly<Record<string, KernelValue>>;
type ServiceMethod = (...args: readonly KernelValue[]) => KernelValue | Thenable;
type ErrorLike = { name?: KernelValue; code?: KernelValue };
type Thenable = PromiseLike<KernelValue>;
type SpanContext = {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly requestId?: string;
};
type Telemetry = Pick<Observability, "emit" | "increment" | "logger">;
type SpanEnv = { readonly storage: AsyncLocalStorage<SpanContext>; readonly telemetry: Telemetry };
type RunSpan = <T>(name: string, fn: () => T, meta?: Fields) => T;

function isPromiseLike(value: unknown): value is Thenable {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return false;
  return typeof (value as { then?: KernelValue }).then === "function";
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
type Boundary = {
  token: ServiceToken<KernelValue>;
  run: RunSpan;
  plugin: string;
  intercept?: ((call: ServiceCall) => void) | undefined;
};
function invoke<T>(boundary: Boundary, method: string, args: ServiceCall["args"], fn: () => T): T | Thenable {
  const { token, run, plugin, intercept } = boundary;
  const service = token.name;
  return run(
    method ? `${service}.${method}` : service,
    () => {
      intercept?.({ service, method, args, controls: token.contract?.controls?.[method] });
      const result = fn();
      if (!token.contract?.facades?.includes(method)) return result;
      const wrap = (value: KernelValue) => wrapValue(boundary, value, `${method}()`);
      return isPromiseLike(result) ? result.then(wrap) : wrapValue(boundary, result, `${method}()`);
    },
    { plugin, service, method },
  );
}
function wrapObject<T extends object>(target: T, boundary: Boundary, path: string): T {
  const cache = new Map<PropertyKey, { raw: KernelValue; wrapped: KernelValue | ServiceMethod }>();
  const bind = (prop: PropertyKey, raw: KernelValue): KernelValue | ServiceMethod => {
    const method = path ? `${path}.${String(prop)}` : String(prop);
    if (typeof raw === "function" && prop !== "then") {
      const fn = raw as ServiceMethod;
      return (...args: KernelValue[]) => invoke(boundary, method, args, () => fn.apply(target, args));
    }
    if (boundary.token.contract?.nested?.includes(method) && isWrappableObject(raw)) {
      return wrapObject(raw, boundary, method);
    }
    return raw;
  };
  const member = (prop: PropertyKey, raw: KernelValue): KernelValue | ServiceMethod => {
    const cached = cache.get(prop);
    if (cached && cached.raw === raw) return cached.wrapped;
    const wrapped = bind(prop, raw);
    if (wrapped !== raw) cache.set(prop, { raw, wrapped });
    return wrapped;
  };
  const descOf = (prop: PropertyKey): PropertyDescriptor | undefined => {
    const desc = Reflect.getOwnPropertyDescriptor(target, prop);
    return desc && "value" in desc ? { ...desc, value: member(prop, desc.value as KernelValue) } : desc;
  };
  const host = Object.isFrozen(target) ? freezeHost(target, descOf) : ({} as T);
  return new Proxy(host, {
    get: (_h, prop) => member(prop, Reflect.get(target, prop, target) as KernelValue),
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
function wrapValue<T>(boundary: Boundary, value: T, path = ""): T {
  if (typeof value === "function") {
    return new Proxy(value as object, {
      apply: (t, thisArg: KernelValue, args: KernelValue[]) =>
        invoke(boundary, path, args, () => Reflect.apply(t as ServiceMethod, thisArg, args)),
    }) as T;
  }
  return isWrappableObject(value as KernelValue) ? (wrapObject(value as object, boundary, path) as T) : value;
}
function makeSpan(parent: SpanContext | undefined, name: string, meta: Fields): { span: SpanContext; base: Fields } {
  const requestId = parent?.requestId ?? (typeof meta["requestId"] === "string" ? meta["requestId"] : undefined);
  const span: SpanContext = {
    ...(requestId && { requestId }),
    traceId: parent?.traceId ?? crypto.randomUUID(),
    spanId: crypto.randomUUID(),
    ...(parent ? { parentSpanId: parent.spanId } : {}),
  };
  return { span: Object.freeze(span), base: { ...meta, span: name, ...span } };
}
function safeRead(read: () => KernelValue): KernelValue {
  try {
    return read();
  } catch {
    return undefined;
  }
}
function errorMeta(error: KernelValue): Fields {
  if (safeRead(() => error instanceof Error) !== true) return { errorType: typeof error };
  const rawName = safeRead(() => (error as ErrorLike).name);
  const errorType = typeof rawName === "string" && rawName.length > 0 ? rawName : "Error";
  const code = safeRead(() => (error as ErrorLike).code);
  return typeof code === "string" || typeof code === "number" ? { errorType, errorCode: String(code) } : { errorType };
}
function executeSpan<T>(env: SpanEnv, name: string, fn: () => T, meta: Fields): T {
  const { span, base } = makeSpan(env.storage.getStore(), name, meta);
  const start = performance.now();
  env.telemetry.emit("span.start", { ...base, startedAt: start });
  const finish = (status: "ok" | "error", error?: unknown): void => {
    const end = { ...base, startedAt: start, status, durationMs: performance.now() - start };
    env.telemetry.emit("span.end", status === "ok" ? end : { ...end, ...errorMeta(error as KernelValue) });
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
    ) as T;
  } catch (error) {
    finish("error", error as KernelValue);
    throw error;
  }
}
export function createTracing(telemetry: SpanEnv["telemetry"], intercept?: Boundary["intercept"]) {
  const env: SpanEnv = { storage: new AsyncLocalStorage<SpanContext>(), telemetry };
  const runSpan: RunSpan = <T>(name: string, fn: () => T, meta: Fields = {}): T => executeSpan(env, name, fn, meta);
  return {
    currentSpan: () => env.storage.getStore(),
    async withSpan<T>(name: string, fn: () => T | Promise<T>, meta?: Fields): Promise<T> {
      return await runSpan(name, fn, meta);
    },
    wrapService: <T>(plugin: string, token: ServiceToken<T>, value: T): T =>
      wrapValue({ plugin, token: token as ServiceToken<KernelValue>, run: runSpan, intercept }, value),
    loggerFor: (plugin: string): Logger => ({
      log(message, fields = {}) {
        if (message === "span.start" || message === "span.end") return;
        const ctx = env.storage.getStore() ?? { traceId: "none", spanId: "none" };
        telemetry.emit(message, { ...fields, plugin, ...ctx });
      },
    }),
  };
}
export type Tracer = ReturnType<typeof createTracing>;
