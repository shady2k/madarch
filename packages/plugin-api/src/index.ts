export type Disposable = () => void | Promise<void>;
export type ServiceToken<T> = { readonly name: string; readonly type?: T };
export interface PluginManifest {
  id: string;
  requires: readonly string[];
  optional?: readonly string[];
  provides: readonly string[];
}
export interface PluginContext {
  get<T>(token: ServiceToken<T>): T | undefined;
  provide<T>(token: ServiceToken<T>, value: T): Disposable;
  effect(setup: () => Disposable | Promise<Disposable>): Disposable;
}
export interface Plugin {
  manifest: PluginManifest;
  setup(context: PluginContext): void | Promise<void>;
}
