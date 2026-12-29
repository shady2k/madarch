const MAX_DEPTH = 12;

const isJsonContainer = (trimmed: string): boolean =>
  (trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"));

function parseNestedJsonString(value: string): object | null {
  const trimmed = value.trim();
  if (!isJsonContainer(trimmed)) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed !== null && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function formatObject(value: object, depth: number): Record<string, unknown> {
  const out = Object.create(null) as Record<string, unknown>;
  for (const [key, item] of Object.entries(value)) {
    Object.defineProperty(out, key, {
      value: formatNestedJson(item, depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

export function formatNestedJson(value: unknown, depth = 0): unknown {
  if (depth >= MAX_DEPTH) return value;
  if (typeof value === "string") {
    const parsed = parseNestedJsonString(value);
    return parsed ? formatNestedJson(parsed, depth + 1) : value;
  }
  if (Array.isArray(value)) return value.map((item) => formatNestedJson(item, depth + 1));
  return value !== null && typeof value === "object" ? formatObject(value, depth) : value;
}

export function formatEventJson(value: unknown): {
  readonly formatted: string;
  readonly raw: string;
  readonly hasExpanded: boolean;
} {
  const raw = JSON.stringify(value, null, 2);
  const formatted = JSON.stringify(formatNestedJson(value), null, 2);
  return { formatted, raw, hasExpanded: formatted !== raw };
}
