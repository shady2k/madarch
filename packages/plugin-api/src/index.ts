export {
  checkAllowedExtensions,
  checkExtensionGrant,
  checkRequiredMethods,
  extensionKey,
  extensionMap,
  extensionsChecksum,
  normalizeExtensions,
  parseCapabilityRef,
  parseCapabilityVersions,
  readServiceMember,
  verifyProvidedExtensions,
  type ExtensionDeclaration,
  type ExtensionInspector,
  type ExtensionMap,
  type ExtensionResolver,
} from "./extensions.ts";
import type { ExtensionDeclaration } from "./extensions.ts";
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
/** A bare name is shorthand for version 1.0.0. */
type Capability =
  | string
  | (Pick<ServiceToken<unknown>, "name" | "version"> & {
      readonly extensions?: readonly ExtensionDeclaration[];
    });
export interface PluginManifest {
  id: string;
  /** Minimum supported version within the requested major. */
  requires: readonly Capability[];
  optional?: readonly Capability[];
  /** Exact versions published by the plugin. */
  provides: readonly Capability[];
  description?: string;
}
export interface PluginContext {
  get: <T>(token: ServiceToken<T>) => T | undefined;
  provide<T>(token: ServiceToken<T>, value: T): Disposable;
  effect(setup: () => Disposable | Promise<Disposable>): Disposable;
  log: Logger;
  logs?: ExtensionPoint<
    (entry: Readonly<{ message: string; fields: Readonly<Record<string, unknown>> }>) => void | Promise<void>
  >;
  withSpan: <T>(name: string, fn: () => T | Promise<T>) => Promise<T>;
  signal: AbortSignal;
}
export interface Plugin {
  manifest: PluginManifest;
  migrations?: readonly Migration[];
  setup(context: PluginContext): void | Promise<void>;
}
