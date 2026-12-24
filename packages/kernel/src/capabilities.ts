import { parseCapabilityVersions } from "@madarch/contract-queue";
import {
  checkExtensionGrant,
  contractReference,
  extensionMap,
  extensionsChecksum,
  snapshotManifest,
  verifyProvidedExtensions,
  type ExtensionMap,
  type ExtensionResolver,
  type Plugin,
  type PluginManifest,
  type ServiceToken,
} from "@madarch/plugin-api";
export type Capability = Plugin["manifest"]["provides"][number];
type Versions = ReadonlyMap<string, string>;
type Refs = readonly Capability[];
type GrantSpec = Readonly<{ read?: Refs; provide?: Refs; checksum?: string; observeLogs?: boolean }>;
type FrozenGrant = Readonly<{
  read: Versions;
  provide: Versions;
  extensions: ExtensionMap;
  inspectExtensions: ExtensionResolver | undefined;
  checksum: string | undefined;
  observeLogs: boolean;
}>;
export type HostGrants = Readonly<Record<string, GrantSpec>>;
export type FrozenGrants = ReadonlyMap<string, FrozenGrant>;
export interface FrozenCaps extends FrozenGrant {
  readonly id: string;
  readonly requires: readonly string[];
  readonly consumed: ExtensionMap;
  readonly checksum: string;
}
export type AdmittedPlugin = { readonly plugin: Plugin; readonly manifest: PluginManifest; readonly caps: FrozenCaps };
const FORBIDDEN_IDS = new Set(["__proto__", "constructor", "toString"]);
export function capability(ref: Capability) {
  const { name, version } = contractReference(ref);
  return { name, key: `${name}@${version.split(".", 1)[0] ?? ""}`, version };
}
const keyOf = (ref: Capability) => capability(ref).key;
export const incompatible = (keys: Iterable<string>, key: string, min: string, actual?: string): boolean =>
  actual === undefined
    ? [...keys].some((id) => id.startsWith(key.slice(0, key.indexOf("@") + 1)))
    : !atLeast(actual, min);
export const atLeast = (actual: string, min?: string): boolean => !!min && Bun.semver.order(actual, min) >= 0;
const versions = (refs?: readonly Capability[]) => parseCapabilityVersions(refs, capability);
function checksum({ id, version, requires, optional = [], provides }: PluginManifest): string {
  const entries = [requires, optional, provides].map((refs) => [...versions(refs)]);
  const exts = extensionsChecksum(extensionMap(provides, keyOf));
  return JSON.stringify(exts.length ? [id, version, ...entries, exts] : [id, version, ...entries]);
}
export const manifestChecksum = (manifest: PluginManifest): string => checksum(snapshotManifest(manifest));
export function freezeGrants(grants?: HostGrants, inspectExtensions?: ExtensionResolver): FrozenGrants | undefined {
  if (!grants) return undefined;
  const frozen = new Map<string, FrozenGrant>();
  for (const id of Object.keys(grants)) {
    const e = Object.hasOwn(grants, id) && !FORBIDDEN_IDS.has(id) ? grants[id] : undefined;
    if (!e) continue;
    const [read, provide, extensions] = [versions(e.read), versions(e.provide), extensionMap(e.provide, keyOf)];
    const observeLogs = Object.hasOwn(e, "observeLogs") && e.observeLogs === true;
    frozen.set(id, { read, provide, extensions, inspectExtensions, checksum: e.checksum, observeLogs });
  }
  return frozen;
}
function checkAllowed(requested: Versions, allowed: Versions, mode: "read" | "provide"): void {
  for (const [key, version] of requested)
    if (!(mode === "read" ? atLeast(version, allowed.get(key)) : version === allowed.get(key)))
      throw new Error(`Unauthorized ${mode} service: ${key}`);
}
export function admitPlugin(plugin: Plugin, grants?: FrozenGrants): AdmittedPlugin {
  const manifest = snapshotManifest(plugin.manifest);
  const { id, requires, optional = [], provides } = manifest;
  const grant = grants && !FORBIDDEN_IDS.has(id) ? grants.get(id) : undefined;
  if (!grant) throw new Error(grants ? `Unauthorized plugin: ${id}` : "Missing host grants");
  const read = versions([...requires, ...optional]);
  const [provide, extensions, digest] = [versions(provides), extensionMap(provides, keyOf), checksum(manifest)];
  checkAllowed(read, grant.read, "read");
  checkAllowed(provide, grant.provide, "provide");
  checkExtensionGrant(provides, extensions, grant.extensions, keyOf, capability, grant.inspectExtensions);
  if (grant.checksum !== undefined && digest !== grant.checksum) throw new Error(`Manifest checksum mismatch: ${id}`);
  const consumed = extensionMap([...optional, ...requires], keyOf);
  const caps = { ...grant, id, requires: requires.map(keyOf), read, provide, extensions, consumed, checksum: digest };
  return { plugin, manifest, caps };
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
  verifyProvidedExtensions(service.key, caps.extensions.get(service.key), caps.inspectExtensions?.(service), value);
  return service;
}
