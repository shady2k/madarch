export {
  checkExtensionGrant,
  extensionKey,
  extensionMap,
  extensionsChecksum,
  normalizeExtensions,
  verifyProvidedExtensions,
  type ExtensionDeclaration,
  type ExtensionInspector,
  type ExtensionMap,
  type ExtensionResolver,
} from "./extensions.ts";
export {
  JSON_DICTIONARY_PATTERN,
  MAX_JSON_DEPTH,
  jsonDictionary,
  jsonValueDefinitions,
  jsonValueRef,
} from "./json-schema.ts";
import { parseRefExtensions, type ExtensionDeclaration } from "./extensions.ts";
export type Disposable = () => void | Promise<void>;
type ControlArgument = "signal" | "callback" | "handle" | "operation-provider" | "client-grant" | readonly string[];
interface ServiceContract {
  readonly requiredMethods?: readonly string[];
  readonly nested?: readonly string[];
  readonly facades?: readonly string[];
  readonly controls?: Readonly<Record<string, Readonly<Record<number, ControlArgument>>>>;
}
export type ServiceToken<T> = {
  readonly name: string;
  readonly version: string;
  readonly type?: T;
  readonly contract?: ServiceContract;
};
export interface ServiceCall {
  readonly service: string;
  readonly method: string;
  readonly args: readonly unknown[];
  readonly controls: NonNullable<ServiceContract["controls"]>[string] | undefined;
}
export interface Migration {
  id: string;
  checksum: string;
  apply(context: Pick<PluginContext, "get" | "signal" | "log" | "withSpan">): void | Promise<void>;
}
export interface Logger {
  log(message: string, fields?: Readonly<Record<string, unknown>>): void;
}
export interface ExtensionPoint<T> {
  subscribe(listener: T): Disposable;
}
type Capability = Pick<ServiceToken<unknown>, "name" | "version"> & {
  readonly extensions?: readonly ExtensionDeclaration[];
};
export interface PluginManifest {
  id: string;
  /** Plugin release version, independent of its contracts. */
  version: string;
  /** Minimum supported version within the requested major. */
  requires: readonly Capability[];
  optional?: readonly Capability[];
  /** Exact versions published by the plugin. */
  provides: readonly Capability[];
}
/** Identity and lifetime supplied by the kernel, not by the service caller. */
export interface ServiceConsumer {
  readonly callerId: string;
  readonly extensions: readonly ExtensionDeclaration[];
  readonly signal: AbortSignal;
  state(): "staging" | "published" | "revoked";
  event(
    topic: string,
  ): (Pick<ExtensionDeclaration, "eventVersion" | "payloadSchema"> & { readonly owner: string }) | undefined;
}
export interface PluginContext {
  get: <T>(token: ServiceToken<T>) => T | undefined;
  provide<T>(token: ServiceToken<T>, value: T, forConsumer?: (binding: ServiceConsumer) => T): Disposable;
  effect(setup: () => Disposable | Promise<Disposable>): Disposable;
  log: Logger;
  logs?: ExtensionPoint<
    (entry: Readonly<{ message: string; fields: Readonly<Record<string, unknown>> }>) => void | Promise<void>
  >;
  currentSpan?: () =>
    | Readonly<{ traceId: string; spanId: string; parentSpanId?: string; readonly requestId?: string }>
    | undefined;
  withSpan: <T>(name: string, fn: () => T | Promise<T>, meta?: Readonly<{ requestId?: string }>) => Promise<T>;
  signal: AbortSignal;
}
export interface Plugin {
  manifest: PluginManifest;
  migrations?: readonly Migration[];
  setup(context: PluginContext): void | Promise<void>;
}
const versionPattern = /^(0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?![\s\S])/;
export function isReleaseVersion(version: unknown): version is string {
  return typeof version === "string" && versionPattern.test(version);
}
export function contractReference(ref: unknown): Capability {
  if (ref === null || typeof ref !== "object" || Array.isArray(ref))
    throw new Error("Invalid capability reference: expected { name, version }");
  const { name, version, extensions } = ref as Partial<Capability>;
  if (typeof name !== "string" || !name || /@|\.v\d+$/.test(name))
    throw new Error(`Invalid capability name: ${String(name)}`);
  if (!isReleaseVersion(version)) throw new Error(`Invalid capability version: ${name}`);
  return parseRefExtensions(name, version, extensions);
}
type ApiValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly ApiValue[]
  | { readonly [key: string]: ApiValue };
function contractRefs(refs: readonly Capability[], id: string, field: string): readonly Capability[] {
  if (!Array.isArray(refs)) throw new Error(`Invalid manifest field: ${id}.${field}`);
  return Object.freeze(refs.map((ref) => Object.freeze(contractReference(ref))));
}
export function snapshotManifest({ id, version, requires, optional, provides }: PluginManifest): PluginManifest {
  if (!isReleaseVersion(version)) throw new Error(`Invalid plugin version: ${id} (expected major.minor.patch)`);
  return Object.freeze({
    id,
    version,
    requires: contractRefs(requires, id, "requires"),
    ...(optional === undefined ? {} : { optional: contractRefs(optional, id, "optional") }),
    provides: contractRefs(provides, id, "provides"),
  });
}
function readMember(value: ApiValue, key: string): ApiValue {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return undefined;
  return Reflect.get(value, key) as ApiValue;
}
export function requireMethods<T>(token: ServiceToken<T>, value: T): void {
  for (const method of token.contract?.requiredMethods ?? []) {
    const member = method.split(".").reduce<ApiValue>(readMember, value as ApiValue);
    if (typeof member !== "function") throw new Error(`Incomplete service: ${token.name}.${method}`);
  }
}
