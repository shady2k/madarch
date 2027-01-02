import type { ExtensionDeclaration, PluginManifest, ServiceConsumer } from "@madarch/plugin-api";

function normalizeLocaleEntry(slot: string, lang: string, entry: NonNullable<ExtensionDeclaration["locales"]>[string]) {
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
  return Object.freeze(
    Object.fromEntries(Object.entries(locales).map(([lang, entry]) => [lang, normalizeLocaleEntry(slot, lang, entry)])),
  );
}
type EventMetaValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly EventMetaValue[]
  | { readonly [key: string]: EventMetaValue };
function checkMetadata(slot: string, description: EventMetaValue, triggerable: EventMetaValue): void {
  if (description !== undefined && typeof description !== "string")
    throw new Error(`Invalid extension description for slot: ${slot}`);
  if (triggerable !== undefined && typeof triggerable !== "boolean")
    throw new Error(`Invalid extension triggerable flag for slot: ${slot}`);
}
export interface ManifestEvent {
  readonly topic: string;
  readonly owner: string;
  readonly locales: NonNullable<ExtensionDeclaration["locales"]>;
  readonly description?: string;
  readonly triggerable: boolean;
  readonly eventVersion?: string;
  readonly payloadSchema?: NonNullable<ExtensionDeclaration["payloadSchema"]>;
}
function eventContract({ id, eventVersion, payloadSchema }: ExtensionDeclaration) {
  if (eventVersion !== undefined && payloadSchema !== undefined) return { eventVersion, payloadSchema };
  if (eventVersion !== undefined || payloadSchema !== undefined)
    throw new Error(`Incomplete event contract: ${id ?? ""}`);
  return {};
}
function toManifestEvent(owner: string, ext: ExtensionDeclaration): ManifestEvent | undefined {
  if (ext.slot !== "event") return undefined;
  checkMetadata(ext.slot, ext.description, ext.triggerable);
  const locales = normalizeLocales(ext.slot, ext.locales);
  if (!ext.id || !locales?.en) throw new Error(`Incomplete event declaration: ${owner}`);
  return Object.freeze({
    topic: ext.id,
    owner,
    locales,
    ...eventContract(ext),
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
export function bindEventConsumer(
  callerId: string,
  signal: AbortSignal,
  phaseOf: ServiceConsumer["state"],
  sources: { staged: () => readonly ManifestEvent[]; live: () => readonly ManifestEvent[] },
): Omit<ServiceConsumer, "extensions"> {
  const state = () => (signal.aborted ? "revoked" : phaseOf());
  return Object.freeze({
    callerId,
    signal,
    state,
    event(topic: string) {
      const phase = state();
      if (phase === "revoked") return undefined;
      return (phase === "staging" ? sources.staged() : sources.live()).find((event) => event.topic === topic);
    },
  });
}
export function visibleEvents(events: readonly ManifestEvent[], active: (owner: string) => boolean) {
  const visible = events.filter(({ owner }) => active(owner));
  return visible.length === events.length ? events : Object.freeze(visible);
}
export function scopedService<T>(
  entry: { value: T; scoped?: ((binding: ServiceConsumer) => T) | undefined } | undefined,
  binding: Omit<ServiceConsumer, "extensions">,
  extensions: ServiceConsumer["extensions"] = Object.freeze([]),
): T | undefined {
  return entry?.scoped ? entry.scoped(Object.freeze({ ...binding, extensions })) : entry?.value;
}
type Capability = PluginManifest["requires"][number];
export function parseCapabilityVersions(
  refs: readonly Capability[] | undefined,
  parseRef: (ref: Capability) => { readonly key: string; readonly version: string },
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
