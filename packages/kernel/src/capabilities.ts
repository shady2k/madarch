import type { ExtensionDeclaration, Plugin, ServiceToken } from "@madarch/plugin-api";
export type Capability = Plugin["manifest"]["provides"][number];
type Versions = ReadonlyMap<string, string>;
type ExtensionMap = ReadonlyMap<string, readonly ExtensionDeclaration[]>;
type Refs = readonly Capability[];
type GrantSpec = Readonly<{ read?: Refs; provide?: Refs; checksum?: string; observeLogs?: boolean }>;
type FrozenGrant = Readonly<{
  read: Versions;
  provide: Versions;
  extensions: ExtensionMap;
  checksum: string | undefined;
  observeLogs: boolean;
}>;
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
function validFormats(slot: string, formats?: readonly string[]): readonly string[] | undefined {
  if (formats === undefined) return undefined;
  if (!formats.length || formats.some((f) => !f.trim())) throw new Error(`Invalid extension formats for slot: ${slot}`);
  return Object.freeze([...formats]);
}
function normalizeExtension(ext: ExtensionDeclaration): ExtensionDeclaration {
  if (!ext.slot.trim()) throw new Error("Invalid extension slot");
  if (ext.id !== undefined && !ext.id.trim()) throw new Error(`Invalid extension id for slot: ${ext.slot}`);
  const formats = validFormats(ext.slot, ext.formats);
  return Object.freeze({
    slot: ext.slot,
    ...(ext.id !== undefined ? { id: ext.id } : {}),
    ...(formats !== undefined ? { formats } : {}),
  });
}
function normalizeExtensions(exts: readonly ExtensionDeclaration[]): readonly ExtensionDeclaration[] {
  return Object.freeze(exts.map(normalizeExtension));
}
function extensionKey(ext: ExtensionDeclaration): string {
  if (ext.id !== undefined) return `${ext.slot}:${ext.id}`;
  if (ext.formats !== undefined) return `${ext.slot}:formats:${[...ext.formats].sort().join(",")}`;
  return ext.slot;
}
function extensionMap(refs: readonly Capability[] = []): ExtensionMap {
  const result = new Map<string, readonly ExtensionDeclaration[]>();
  for (const ref of refs) {
    if (typeof ref === "string" || ref.extensions === undefined) continue;
    const { key } = capability(ref);
    result.set(key, normalizeExtensions(ref.extensions));
  }
  return result;
}
export function manifestChecksum({ id, requires, optional = [], provides, description }: Plugin["manifest"]): string {
  const entries = [requires, optional, provides].map((refs) => [...versions(refs)]);
  const exts = [...extensionMap(provides)].map(([key, list]) => [key, list.map(extensionKey).sort()]);
  const base = [id, ...entries, description ?? ""];
  return JSON.stringify(exts.length ? [...base, exts] : base);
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
        extensions: extensionMap(e.provide),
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
function checkAllowedExtensions(requested: ExtensionMap, allowed: ExtensionMap): void {
  for (const [key, permitted] of allowed) {
    const permittedKeys = new Set(permitted.map(extensionKey));
    const actual = requested.get(key);
    if (!actual) continue;
    for (const ext of actual) {
      const extKey = extensionKey(ext);
      if (!permittedKeys.has(extKey)) throw new Error(`Unauthorized extension: ${extKey} for ${key}`);
    }
  }
}
export function admitPlugin(plugin: Plugin, grants?: FrozenGrants): AdmittedPlugin {
  const manifest = plugin.manifest;
  const { id, requires, optional = [], provides } = manifest;
  if (!grants) throw new Error("Missing host grants");
  const grant = FORBIDDEN_IDS.has(id) ? undefined : grants.get(id);
  if (!grant) throw new Error(`Unauthorized plugin: ${id}`);
  const read = versions([...requires, ...optional]);
  const provide = versions(provides);
  const extensions = extensionMap(provides);
  const checksum = manifestChecksum(manifest);
  checkAllowed(read, grant.read, "read");
  checkAllowed(provide, grant.provide, "provide");
  checkAllowedExtensions(extensions, grant.extensions);
  if (grant.checksum !== undefined && checksum !== grant.checksum) throw new Error(`Manifest checksum mismatch: ${id}`);
  return {
    plugin,
    caps: { ...grant, id, requires: requires.map((ref) => capability(ref).key), read, provide, extensions, checksum },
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
export function admitProvide<T>(caps: FrozenCaps, token: ServiceToken<T>, value: T) {
  const service = requireCapability(caps, token, "provide");
  const declared = caps.extensions.get(service.key);
  if (!token.describeExtensions) {
    if (declared !== undefined) throw new Error(`Missing extension descriptor for service: ${service.key}`);
    return service;
  }
  const actual = normalizeExtensions(token.describeExtensions(value));
  const allowed = new Set((declared ?? []).map(extensionKey));
  for (const ext of actual) {
    const extKey = extensionKey(ext);
    if (!allowed.has(extKey)) throw new Error(`Undeclared extension: ${extKey} for ${service.key}`);
  }
  return service;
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
