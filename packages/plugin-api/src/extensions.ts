export interface ExtensionDeclaration {
  readonly slot: string;
  readonly id?: string;
  readonly formats?: readonly string[];
  readonly locales?: Readonly<Record<string, Readonly<{ title: string; description?: string }>>>;
  readonly description?: string;
  readonly triggerable?: boolean;
  readonly eventVersion?: string;
  readonly accessOperation?: string;
  readonly countProjection?: string;
  readonly payloadSchema?: Readonly<Record<string, unknown>>;
}
export type ExtensionInspector = (value: unknown) => readonly ExtensionDeclaration[];
type Ref = { readonly name: string; readonly version: string; readonly extensions?: readonly ExtensionDeclaration[] };
type Svc = Pick<Ref, "name" | "version"> & { readonly key: string };
export type ExtensionResolver = (service: Svc) => ExtensionInspector | undefined;
export type ExtensionMap = ReadonlyMap<string, readonly ExtensionDeclaration[]>;
const checkFormats = (slot: string, f: readonly string[]) => {
  if (!f.length || f.some((x) => !x.trim())) throw new Error(`Invalid extension formats for slot: ${slot}`);
  return Object.freeze([...f]);
};
function freezeSchema<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freezeSchema(child);
  }
  return Object.freeze(value);
}
function normalizeOne(ext: ExtensionDeclaration): ExtensionDeclaration {
  const { slot, id, formats, locales } = ext;
  if (!slot.trim() || !(id ?? slot).trim()) throw new Error(`Invalid extension slot or id: ${slot}`);
  const copy = { ...ext };
  if (ext.payloadSchema) copy.payloadSchema = freezeSchema(structuredClone(ext.payloadSchema));
  if (formats) copy.formats = checkFormats(slot, formats);
  if (locales) {
    copy.locales = Object.freeze(structuredClone(locales));
    for (const text of Object.values(copy.locales)) Object.freeze(text);
  }
  return Object.freeze(copy);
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
const runtimeOnly = (declared?: readonly ExtensionDeclaration[]) =>
  declared?.filter((ext) => ext.slot !== "event" && ext.slot !== "event.subscription");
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
