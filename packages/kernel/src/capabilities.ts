import type { Plugin, ServiceToken } from "@madarch/plugin-api";
export type Capability = Plugin["manifest"]["provides"][number];
type Versions = ReadonlyMap<string, string>;
type Refs = readonly Capability[];
type GrantSpec = Readonly<{ read?: Refs; provide?: Refs; checksum?: string; observeLogs?: boolean }>;
type FrozenGrant = Readonly<{ read: Versions; provide: Versions; checksum: string | undefined; observeLogs: boolean }>;
export type HostGrants = Readonly<Record<string, GrantSpec>>;
export type FrozenGrants = ReadonlyMap<string, FrozenGrant>;
export interface FrozenCaps extends FrozenGrant {
  readonly id: string;
  readonly requires: readonly string[];
  readonly checksum: string;
}
export type AdmittedPlugin = { readonly plugin: Plugin; readonly caps: FrozenCaps };
const FORBIDDEN_IDS = new Set(["__proto__", "constructor", "toString"]);
export function capability(ref: Capability): { name: string; key: string; version: string } {
  const { name, version } = typeof ref === "string" ? { name: ref, version: "1.0.0" } : ref;
  if (!name || /@|\.v\d+$/.test(name)) throw new Error(`Invalid capability name: ${name}`);
  const major = /^(0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.exec(version)?.[1];
  if (major === undefined) throw new Error(`Invalid capability version: ${name} ${version}`);
  return { name, key: `${name}@${major}`, version };
}
export function incompatible(keys: Iterable<string>, key: string, min: string, actual?: string): boolean {
  const family = key.slice(0, key.indexOf("@") + 1);
  return actual === undefined ? [...keys].some((id) => id.startsWith(family)) : !atLeast(actual, min);
}
export const atLeast = (actual: string, min?: string): boolean => !!min && Bun.semver.order(actual, min) >= 0;
function versions(refs: readonly Capability[] = []): Versions {
  const result = new Map<string, string>();
  for (const ref of refs) {
    const { key, version } = capability(ref);
    const earlier = result.get(key);
    if (earlier !== undefined && earlier !== version) throw new Error(`Conflicting versions for ${key}`);
    result.set(key, version);
  }
  return result;
}
export function manifestChecksum({ id, requires, optional = [], provides, description }: Plugin["manifest"]): string {
  const entries = [requires, optional, provides].map((refs) => [...versions(refs)]);
  return JSON.stringify([id, ...entries, description ?? ""]);
}
export function freezeGrants(grants?: HostGrants): FrozenGrants | undefined {
  if (!grants) return undefined;
  const frozen = new Map<string, FrozenGrant>();
  for (const id of Object.keys(grants)) {
    const e = Object.hasOwn(grants, id) && !FORBIDDEN_IDS.has(id) ? grants[id] : undefined;
    if (e)
      frozen.set(id, {
        read: versions(e.read),
        provide: versions(e.provide),
        checksum: e.checksum,
        observeLogs: Object.hasOwn(e, "observeLogs") && e.observeLogs === true,
      });
  }
  return frozen;
}
function checkAllowed(requested: Versions, allowed: Versions, mode: "read" | "provide"): void {
  for (const [key, version] of requested)
    if (!(mode === "read" ? atLeast(version, allowed.get(key)) : version === allowed.get(key)))
      throw new Error(`Unauthorized ${mode} service: ${key}`);
}
export function admitPlugin(plugin: Plugin, grants?: FrozenGrants): AdmittedPlugin {
  const manifest = plugin.manifest;
  const { id, requires, optional = [], provides } = manifest;
  if (!grants) throw new Error("Missing host grants");
  const grant = FORBIDDEN_IDS.has(id) ? undefined : grants.get(id);
  if (!grant) throw new Error(`Unauthorized plugin: ${id}`);
  const read = versions([...requires, ...optional]);
  const provide = versions(provides);
  const checksum = manifestChecksum(manifest);
  checkAllowed(read, grant.read, "read");
  checkAllowed(provide, grant.provide, "provide");
  if (grant.checksum !== undefined && checksum !== grant.checksum) throw new Error(`Manifest checksum mismatch: ${id}`);
  return {
    plugin,
    caps: { ...grant, id, requires: requires.map((ref) => capability(ref).key), read, provide, checksum },
  };
}
export const admitPlugins = (plugins: readonly Plugin[], grants?: FrozenGrants): AdmittedPlugin[] =>
  plugins.map((plugin) => admitPlugin(plugin, grants));
export function requireCapability(caps: FrozenCaps, ref: Capability, mode: "read" | "provide") {
  const service = capability(ref);
  const declared = caps[mode].get(service.key);
  if (!declared || (mode === "provide" && declared !== service.version))
    throw new Error(`Undeclared ${mode} service: ${service.key}`);
  return atLeast(service.version, declared) ? service : { ...service, version: declared };
}

function readMember(value: unknown, key: string): unknown {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return undefined;
  return Reflect.get(value, key);
}

export function requireMethods<T>(token: ServiceToken<T>, value: T): void {
  for (const method of token.contract?.requiredMethods ?? []) {
    const member = method.split(".").reduce<unknown>(readMember, value);
    if (typeof member !== "function") throw new Error(`Incomplete service: ${token.name}.${method}`);
  }
}
