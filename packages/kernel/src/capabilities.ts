import type { Plugin } from "@madarch/plugin-api";
type Strings = readonly string[];
type StrSet = ReadonlySet<string>;
type GrantSpec = { readonly read?: Strings; readonly provide?: Strings; readonly checksum?: string };
type FrozenGrant = { readonly read: StrSet; readonly provide: StrSet; readonly checksum: string | undefined };
export type HostGrants = Readonly<Record<string, GrantSpec>>;
export type FrozenGrants = ReadonlyMap<string, FrozenGrant>;
export interface FrozenCaps {
  readonly id: string;
  readonly requires: Strings;
  readonly read: StrSet;
  readonly provide: StrSet;
  readonly checksum: string;
}
export type AdmittedPlugin = { readonly plugin: Plugin; readonly caps: FrozenCaps };
const FORBIDDEN_IDS = new Set(["__proto__", "constructor", "toString"]);
export function manifestChecksum(m: Plugin["manifest"]): string {
  return JSON.stringify([m.id, [...m.requires], [...(m.optional ?? [])], [...m.provides], m.description ?? ""]);
}
export function freezeGrants(grants?: HostGrants): FrozenGrants | undefined {
  if (!grants) return undefined;
  const frozen = new Map<string, FrozenGrant>();
  for (const id of Object.keys(grants)) {
    if (!Object.hasOwn(grants, id) || FORBIDDEN_IDS.has(id)) continue;
    const e = grants[id];
    if (e) frozen.set(id, { read: new Set(e.read ?? []), provide: new Set(e.provide ?? []), checksum: e.checksum });
  }
  return frozen;
}
function freezeManifest(plugin: Plugin): FrozenCaps {
  const { id, requires, optional = [], provides } = plugin.manifest;
  const req = [...requires];
  const read = new Set([...req, ...optional]);
  return { id, requires: req, read, provide: new Set(provides), checksum: manifestChecksum(plugin.manifest) };
}
function checkAllowed(requested: StrSet, allowed: StrSet, mode: "read" | "provide"): void {
  for (const name of requested) if (!allowed.has(name)) throw new Error(`Unauthorized ${mode} service: ${name}`);
}
export function admitPlugin(plugin: Plugin, grants?: FrozenGrants): AdmittedPlugin {
  const caps = freezeManifest(plugin);
  if (!grants) throw new Error("Missing host grants");
  const grant = FORBIDDEN_IDS.has(caps.id) ? undefined : grants.get(caps.id);
  if (!grant) throw new Error(`Unauthorized plugin: ${caps.id}`);
  checkAllowed(caps.read, grant.read, "read");
  checkAllowed(caps.provide, grant.provide, "provide");
  if (grant.checksum !== undefined && caps.checksum !== grant.checksum)
    throw new Error(`Manifest checksum mismatch: ${caps.id}`);
  return { plugin, caps };
}
export const admitPlugins = (plugins: readonly Plugin[], grants?: FrozenGrants): AdmittedPlugin[] =>
  plugins.map((plugin) => admitPlugin(plugin, grants));
export function validateGraph(plugins: readonly AdmittedPlugin[]): void {
  const providers = new Map<string, FrozenCaps>();
  for (const { caps } of plugins)
    for (const name of caps.provide) {
      if (providers.has(name)) throw new Error(`Duplicate service: ${name}`);
      providers.set(name, caps);
    }
  const [visited, visiting] = [new Set<FrozenCaps>(), new Set<FrozenCaps>()];
  const visit = (caps: FrozenCaps): void => {
    if (visiting.has(caps)) throw new Error("Dependency cycle");
    if (visited.has(caps)) return;
    visiting.add(caps);
    for (const name of caps.read) {
      const dep = providers.get(name);
      if (dep) visit(dep);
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
