export type Disposable = () => void | Promise<void>;
export type ServiceToken<T> = { readonly name: string; readonly type?: T };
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
export interface PluginManifest {
  id: string;
  requires: readonly string[];
  optional?: readonly string[];
  provides: readonly string[];
  description?: string;
}
export interface PluginContext {
  get<T>(token: ServiceToken<T>): T | undefined;
  provide<T>(token: ServiceToken<T>, value: T): Disposable;
  effect(setup: () => Disposable | Promise<Disposable>): Disposable;
  log: Logger;
  withSpan<T>(name: string, fn: () => T | Promise<T>): Promise<T>;
  signal: AbortSignal;
}
export interface Plugin {
  manifest: PluginManifest;
  migrations?: readonly Migration[];
  setup(context: PluginContext): void | Promise<void>;
}
