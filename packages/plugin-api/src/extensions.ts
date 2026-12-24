export interface ExtensionLocale {
  readonly title: string;
  readonly description?: string;
}
export interface ExtensionDeclaration {
  readonly slot: string;
  readonly id?: string;
  readonly formats?: readonly string[];
  readonly locales?: Readonly<Record<string, ExtensionLocale>>;
  readonly description?: string;
  readonly triggerable?: boolean;
}
export type ExtensionInspector = (value: unknown) => readonly ExtensionDeclaration[];
type Svc = { readonly name: string; readonly version: string; readonly key: string };
export type ExtensionResolver = (service: Svc) => ExtensionInspector | undefined;
export type ExtensionMap = ReadonlyMap<string, readonly ExtensionDeclaration[]>;
type Ref = { readonly name: string; readonly version: string; readonly extensions?: readonly ExtensionDeclaration[] };

const isEventSlot = (slot: string) => slot === "event" || slot === "event.subscription";
const checkFormats = (slot: string, f?: readonly string[]) => {
  if (f !== undefined && (!f.length || f.some((x) => !x.trim())))
    throw new Error(`Invalid extension formats for slot: ${slot}`);
  return f === undefined ? undefined : Object.freeze([...f]);
};
function normalizeLocaleEntry(slot: string, lang: string, entry: ExtensionLocale): ExtensionLocale {
  if (!lang.trim() || typeof entry.title !== "string" || !entry.title.trim())
    throw new Error(`Invalid extension locale ${lang} for slot: ${slot}`);
  if (entry.description !== undefined && typeof entry.description !== "string")
    throw new Error(`Invalid extension locale description ${lang} for slot: ${slot}`);
  return Object.freeze({
    title: entry.title.trim(),
    ...(entry.description !== undefined ? { description: entry.description } : {}),
  });
}
function normalizeLocales(slot: string, locales: ExtensionDeclaration["locales"]) {
  if (locales === undefined) return undefined;
  if (typeof locales !== "object" || Array.isArray(locales))
    throw new Error(`Invalid extension locales for slot: ${slot}`);
  const out: Record<string, ExtensionLocale> = {};
  for (const [lang, entry] of Object.entries(locales)) out[lang] = normalizeLocaleEntry(slot, lang, entry);
  return Object.freeze(out);
}
function checkMetadata(slot: string, description: unknown, triggerable: unknown): void {
  if (description !== undefined && typeof description !== "string")
    throw new Error(`Invalid extension description for slot: ${slot}`);
  if (triggerable !== undefined && typeof triggerable !== "boolean")
    throw new Error(`Invalid extension triggerable flag for slot: ${slot}`);
}
function buildDeclaration(
  base: Pick<ExtensionDeclaration, "slot" | "id" | "formats">,
  locales: ExtensionDeclaration["locales"],
  description: ExtensionDeclaration["description"],
  triggerable: ExtensionDeclaration["triggerable"],
): ExtensionDeclaration {
  const normLocales = normalizeLocales(base.slot, locales);
  return Object.freeze({
    ...base,
    ...(normLocales ? { locales: normLocales } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(triggerable !== undefined ? { triggerable } : {}),
  });
}
function normalizeOne({
  slot,
  id,
  formats,
  locales,
  description,
  triggerable,
}: ExtensionDeclaration): ExtensionDeclaration {
  if (!slot.trim() || (id !== undefined && !id.trim())) throw new Error(`Invalid extension slot or id: ${slot}`);
  checkMetadata(slot, description, triggerable);
  const norm = checkFormats(slot, formats);
  return buildDeclaration(
    { slot, ...(id !== undefined ? { id } : {}), ...(norm ? { formats: norm } : {}) },
    locales,
    description,
    triggerable,
  );
}
export const normalizeExtensions = (exts: readonly ExtensionDeclaration[]) => Object.freeze(exts.map(normalizeOne));
export const parseRefExtensions = (name: string, version: string, ext: unknown): Ref => {
  if (ext === undefined) return { name, version };
  if (!Array.isArray(ext)) throw new Error(`Invalid capability extensions: ${name}`);
  return { name, version, extensions: normalizeExtensions(ext as readonly ExtensionDeclaration[]) };
};
export const extensionKey = ({ slot, id, formats }: ExtensionDeclaration): string =>
  id !== undefined
    ? `${slot}:${id}`
    : formats !== undefined
      ? `${slot}:formats:${[...formats].sort().join(",")}`
      : slot;
export function extensionMap(refs: readonly Ref[] = [], keyOf: (ref: Ref) => string): ExtensionMap {
  const result = new Map<string, readonly ExtensionDeclaration[]>();
  for (const r of refs) if (r.extensions !== undefined) result.set(keyOf(r), normalizeExtensions(r.extensions));
  return result;
}
export const extensionsChecksum = (map: ExtensionMap): readonly (readonly [string, readonly string[]])[] =>
  [...map].map(([key, list]) => [key, list.map(extensionKey).sort()] as const);
const checkGrantKey = (key: string, req: ExtensionMap, allowed: ExtensionMap): void => {
  const permitted = new Set((allowed.get(key) ?? []).map(extensionKey));
  for (const ext of req.get(key) ?? [])
    if (!permitted.has(extensionKey(ext))) throw new Error(`Unauthorized extension: ${extensionKey(ext)} for ${key}`);
};
export function checkExtensionGrant(
  provides: readonly Ref[],
  requested: ExtensionMap,
  allowed: ExtensionMap,
  keyOf: (ref: Ref) => string,
  parseRef: (ref: Ref) => { readonly name: string; readonly version: string },
  resolver?: ExtensionResolver,
): void {
  const keys = new Set([...requested.keys(), ...allowed.keys()]);
  if (resolver) for (const ref of provides) if (resolver({ ...parseRef(ref), key: keyOf(ref) })) keys.add(keyOf(ref));
  for (const key of keys) checkGrantKey(key, requested, allowed);
}
function checkExtensionSets(serviceKey: string, declaredKeys: Set<string>, actualKeys: Set<string>): void {
  for (const k of actualKeys) if (!declaredKeys.has(k)) throw new Error(`Undeclared extension: ${k} for ${serviceKey}`);
  for (const k of declaredKeys) if (!actualKeys.has(k)) throw new Error(`Missing extension: ${k} for ${serviceKey}`);
}
const runtimeOnly = (declared?: readonly ExtensionDeclaration[]) => declared?.filter((ext) => !isEventSlot(ext.slot));
export function verifyProvidedExtensions(
  serviceKey: string,
  declared: readonly ExtensionDeclaration[] | undefined,
  inspector: ExtensionInspector | undefined,
  value: unknown,
): void {
  const runtimeDeclared = runtimeOnly(declared);
  if (!inspector) {
    if (runtimeDeclared?.length) throw new Error(`Missing extension descriptor for service: ${serviceKey}`);
    return;
  }
  const declaredKeys = new Set((runtimeDeclared ?? []).map(extensionKey));
  const actualKeys = new Set(normalizeExtensions(inspector(value)).map(extensionKey));
  checkExtensionSets(serviceKey, declaredKeys, actualKeys);
}
export interface ManifestEvent {
  readonly topic: string;
  readonly owner: string;
  readonly locales: Readonly<Record<string, ExtensionLocale>>;
  readonly description?: string;
  readonly triggerable: boolean;
}
function toManifestEvent(owner: string, ext: ExtensionDeclaration): ManifestEvent | undefined {
  if (ext.slot !== "event" || !ext.id || !ext.locales?.en) return undefined;
  return Object.freeze({
    topic: ext.id,
    owner,
    locales: ext.locales,
    ...(ext.description !== undefined ? { description: ext.description } : {}),
    triggerable: ext.triggerable === true,
  });
}
export function manifestEvents(
  manifests: readonly {
    readonly id: string;
    readonly provides: readonly { readonly extensions?: readonly ExtensionDeclaration[] }[];
  }[],
): readonly ManifestEvent[] {
  const seen = new Map<string, ManifestEvent>();
  for (const manifest of manifests) {
    const exts = manifest.provides.flatMap((cap) => cap.extensions ?? []);
    for (const ext of exts) {
      const event = toManifestEvent(manifest.id, ext);
      if (!event) continue;
      const existing = seen.get(event.topic);
      if (existing) throw new Error(`Duplicate event topic: ${event.topic} (${existing.owner}, ${event.owner})`);
      seen.set(event.topic, event);
    }
  }
  return Object.freeze([...seen.values()].sort((a, b) => a.topic.localeCompare(b.topic)));
}
export function parseCapabilityVersions(
  refs: readonly Ref[] | undefined,
  parseRef: (ref: Ref) => { readonly key: string; readonly version: string },
): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  for (const ref of refs ?? []) {
    const { key, version } = parseRef(ref);
    const earlier = result.get(key);
    if (earlier !== undefined && earlier !== version) throw new Error(`Conflicting versions for ${key}`);
    result.set(key, version);
  }
  return result;
}
