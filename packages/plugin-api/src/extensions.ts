export interface ExtensionDeclaration {
  readonly slot: string;
  readonly id?: string;
  readonly formats?: readonly string[];
}
export type ExtensionInspector = (value: unknown) => readonly ExtensionDeclaration[];
export type ExtensionResolver = (service: {
  readonly name: string;
  readonly version: string;
  readonly key: string;
}) => ExtensionInspector | undefined;
export type ExtensionMap = ReadonlyMap<string, readonly ExtensionDeclaration[]>;
type ExtCapability =
  | string
  | { readonly name: string; readonly version: string; readonly extensions?: readonly ExtensionDeclaration[] };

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

export function normalizeExtensions(exts: readonly ExtensionDeclaration[]): readonly ExtensionDeclaration[] {
  return Object.freeze(exts.map(normalizeExtension));
}

export function extensionKey(ext: ExtensionDeclaration): string {
  if (ext.id !== undefined) return `${ext.slot}:${ext.id}`;
  if (ext.formats !== undefined) return `${ext.slot}:formats:${[...ext.formats].sort().join(",")}`;
  return ext.slot;
}

export function extensionMap(refs: readonly ExtCapability[] = [], keyOf: (ref: ExtCapability) => string): ExtensionMap {
  const result = new Map<string, readonly ExtensionDeclaration[]>();
  for (const ref of refs) {
    if (typeof ref === "string" || ref.extensions === undefined) continue;
    result.set(keyOf(ref), normalizeExtensions(ref.extensions));
  }
  return result;
}

function serviceKeysToCheck(
  requested: ExtensionMap,
  allowed: ExtensionMap,
  serviceIds: ReadonlyMap<string, { readonly name: string; readonly version: string }>,
  resolver?: ExtensionResolver,
): Set<string> {
  const keys = new Set([...requested.keys(), ...allowed.keys()]);
  if (!resolver) return keys;
  for (const [key, { name, version }] of serviceIds) {
    if (resolver({ name, version, key })) keys.add(key);
  }
  return keys;
}

export function checkAllowedExtensions(
  requested: ExtensionMap,
  allowed: ExtensionMap,
  serviceIds: ReadonlyMap<string, { readonly name: string; readonly version: string }>,
  resolver?: ExtensionResolver,
): void {
  for (const key of serviceKeysToCheck(requested, allowed, serviceIds, resolver)) {
    const actual = requested.get(key);
    const permittedKeys = new Set((allowed.get(key) ?? []).map(extensionKey));
    for (const ext of actual ?? []) {
      const extKey = extensionKey(ext);
      if (!permittedKeys.has(extKey)) throw new Error(`Unauthorized extension: ${extKey} for ${key}`);
    }
  }
}

export function extensionsChecksum(map: ExtensionMap): readonly (readonly [string, readonly string[]])[] {
  return [...map].map(([key, list]) => [key, list.map(extensionKey).sort()] as const);
}

export function checkExtensionGrant(
  provides: readonly ExtCapability[],
  requested: ExtensionMap,
  allowed: ExtensionMap,
  keyOf: (ref: ExtCapability) => string,
  parseRef: (ref: ExtCapability) => { readonly name: string; readonly version: string },
  resolver?: ExtensionResolver,
): void {
  const ids = new Map(provides.map((ref) => [keyOf(ref), parseRef(ref)] as const));
  checkAllowedExtensions(requested, allowed, ids, resolver);
}

export function verifyProvidedExtensions(
  serviceKey: string,
  declared: readonly ExtensionDeclaration[] | undefined,
  inspector: ExtensionInspector | undefined,
  value: unknown,
): void {
  if (!inspector) {
    if (declared !== undefined) throw new Error(`Missing extension descriptor for service: ${serviceKey}`);
    return;
  }
  const actual = normalizeExtensions(inspector(value));
  const declaredKeys = new Set((declared ?? []).map(extensionKey));
  const actualKeys = new Set(actual.map(extensionKey));
  for (const key of actualKeys) {
    if (!declaredKeys.has(key)) throw new Error(`Undeclared extension: ${key} for ${serviceKey}`);
  }
  for (const key of declaredKeys) {
    if (!actualKeys.has(key)) throw new Error(`Missing extension: ${key} for ${serviceKey}`);
  }
}

export function readServiceMember(value: unknown, key: string): unknown {
  return value !== null && (typeof value === "object" || typeof value === "function")
    ? Reflect.get(value, key)
    : undefined;
}

export function checkRequiredMethods(
  serviceName: string,
  methods: readonly string[] | undefined,
  value: unknown,
): void {
  for (const method of methods ?? []) {
    if (typeof method.split(".").reduce<unknown>(readServiceMember, value) !== "function") {
      throw new Error(`Incomplete service: ${serviceName}.${method}`);
    }
  }
}

export function parseCapabilityVersions(
  refs: readonly ExtCapability[] | undefined,
  parseRef: (ref: ExtCapability) => { readonly key: string; readonly version: string },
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

export function parseCapabilityRef(ref: ExtCapability): { name: string; key: string; version: string } {
  const { name, version } = typeof ref === "string" ? { name: ref, version: "1.0.0" } : ref;
  if (!name || /@|\.v\d+$/.test(name)) throw new Error(`Invalid capability name: ${name}`);
  const major = /^(0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.exec(version)?.[1];
  if (major === undefined) throw new Error(`Invalid capability version: ${name} ${version}`);
  return { name, key: `${name}@${major}`, version };
}
