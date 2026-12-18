/** Explicit JSON serialization preserving nested Map instances in persisted manifest declarations. */
export function encodeManifestValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (value instanceof Map) return { $map: [...value].map(([key, held]) => [key, encodeManifestValue(held)]) };
  if (Array.isArray(value)) return value.map(encodeManifestValue);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([, held]) => held !== undefined).map(([key, held]) => [key, encodeManifestValue(held)]));
  }
  return value;
}

export function decodeManifestValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeManifestValue);
  if (value !== null && typeof value === 'object') {
    const held = value as Record<string, unknown>;
    if (Array.isArray(held.$map)) return new Map((held.$map as [string, unknown][]).map(([key, one]) => [key, decodeManifestValue(one)]));
    return Object.fromEntries(Object.entries(held).map(([key, one]) => [key, decodeManifestValue(one)]));
  }
  return value;
}
