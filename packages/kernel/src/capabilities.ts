import type { Plugin } from "@madarch/plugin-api";
type GrantSpec = { readonly read?: readonly string[]; readonly provide?: readonly string[] };
type FrozenGrant = { readonly read: ReadonlySet<string>; readonly provide: ReadonlySet<string> };
export type HostGrants = Readonly<Record<string, GrantSpec>>;
export type FrozenGrants = ReadonlyMap<string, FrozenGrant>;
export interface FrozenCaps {
  readonly id: string;
  readonly requires: readonly string[];
  readonly read: ReadonlySet<string>;
  readonly provide: ReadonlySet<string>;
}
export interface AdmittedPlugin {
  readonly plugin: Plugin;
  readonly caps: FrozenCaps;
}
const FORBIDDEN_IDS = new Set(["__proto__", "constructor", "toString"]);
export function freezeGrants(grants?: HostGrants): FrozenGrants | undefined {
  if (!grants) return undefined;
  const frozen = new Map<string, FrozenGrant>();
  for (const id of Object.keys(grants)) {
    if (!Object.hasOwn(grants, id) || FORBIDDEN_IDS.has(id)) continue;
    const entry = grants[id];
    if (entry) frozen.set(id, { read: new Set(entry.read ?? []), provide: new Set(entry.provide ?? []) });
  }
  return frozen;
}
function freezeManifest(plugin: Plugin): FrozenCaps {
  const { id, requires, optional = [], provides } = plugin.manifest;
  const frozenRequires = [...requires];
  return { id, requires: frozenRequires, read: new Set([...frozenRequires, ...optional]), provide: new Set(provides) };
}
function checkAllowed(requested: ReadonlySet<string>, allowed: ReadonlySet<string>, mode: "read" | "provide"): void {
  for (const name of requested) if (!allowed.has(name)) throw new Error(`Unauthorized ${mode} service: ${name}`);
}
export function admitPlugin(plugin: Plugin, grants?: FrozenGrants): AdmittedPlugin {
  const caps = freezeManifest(plugin);
  if (!grants) throw new Error("Missing host grants");
  const grant = FORBIDDEN_IDS.has(caps.id) ? undefined : grants.get(caps.id);
  if (!grant) throw new Error(`Unauthorized plugin: ${caps.id}`);
  checkAllowed(caps.read, grant.read, "read");
  checkAllowed(caps.provide, grant.provide, "provide");
  return { plugin, caps };
}
export function admitPlugins(plugins: readonly Plugin[], grants?: FrozenGrants): AdmittedPlugin[] {
  return plugins.map((plugin) => admitPlugin(plugin, grants));
}
export function validateGraph(plugins: readonly AdmittedPlugin[]): void {
  const providers = new Map<string, FrozenCaps>();
  for (const { caps } of plugins)
    for (const name of caps.provide) {
      if (providers.has(name)) throw new Error(`Duplicate service: ${name}`);
      providers.set(name, caps);
    }
  const visited = new Set<FrozenCaps>();
  const visiting = new Set<FrozenCaps>();
  const visit = (caps: FrozenCaps): void => {
    if (visiting.has(caps)) throw new Error("Dependency cycle");
    if (visited.has(caps)) return;
    visiting.add(caps);
    for (const name of caps.read) {
      const dependency = providers.get(name);
      if (dependency) visit(dependency);
    }
    visiting.delete(caps);
    visited.add(caps);
  };
  for (const { caps } of plugins) visit(caps);
}
export function requireCapability(caps: FrozenCaps, name: string, mode: "read" | "provide"): void {
  const allowed = mode === "provide" ? caps.provide : caps.read;
  if (!allowed.has(name)) throw new Error(`Undeclared ${mode} service: ${name}`);
}
