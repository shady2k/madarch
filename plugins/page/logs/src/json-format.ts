const MAX_DEPTH = 12;
const INDENT = "  ";

const isJsonContainer = (trimmed: string): boolean =>
  (trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"));

function isValidJsonContainer(trimmed: string): boolean {
  if (!isJsonContainer(trimmed)) return false;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed !== null && typeof parsed === "object";
  } catch {
    return false;
  }
}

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

interface JsonCursor {
  readonly text: string;
  pos: number;
}

function skipWs(cursor: JsonCursor): void {
  while (cursor.pos < cursor.text.length && /\s/.test(cursor.text[cursor.pos] ?? "")) {
    cursor.pos += 1;
  }
}

function readStringToken(cursor: JsonCursor): string {
  const start = cursor.pos;
  cursor.pos += 1;
  while (cursor.pos < cursor.text.length) {
    const ch = cursor.text[cursor.pos];
    cursor.pos += 1;
    if (ch === "\\") {
      cursor.pos += 1;
    } else if (ch === '"') {
      break;
    }
  }
  return cursor.text.slice(start, cursor.pos);
}

function readPrimitiveToken(cursor: JsonCursor): string {
  const start = cursor.pos;
  while (cursor.pos < cursor.text.length && !/[\s,\]}:]/.test(cursor.text[cursor.pos] ?? "")) {
    cursor.pos += 1;
  }
  return cursor.text.slice(start, cursor.pos);
}

function pad(level: number): string {
  return INDENT.repeat(level);
}

function formatStringToken(rawToken: string, depth: number, indentLevel: number): string {
  if (depth >= MAX_DEPTH) return rawToken;
  const unescaped = JSON.parse(rawToken) as string;
  const trimmed = unescaped.trim();
  if (!isValidJsonContainer(trimmed)) return rawToken;
  const nested: JsonCursor = { text: trimmed, pos: 0 };
  return formatJsonValue(nested, depth + 1, indentLevel);
}

function formatJsonArray(cursor: JsonCursor, depth: number, indentLevel: number): string {
  cursor.pos += 1;
  skipWs(cursor);
  if (cursor.text[cursor.pos] === "]") {
    cursor.pos += 1;
    return "[]";
  }
  const items: string[] = [];
  const childIndent = pad(indentLevel + 1);
  while (cursor.pos < cursor.text.length) {
    skipWs(cursor);
    items.push(`${childIndent}${formatJsonValue(cursor, depth + 1, indentLevel + 1)}`);
    skipWs(cursor);
    if (cursor.text[cursor.pos] === ",") {
      cursor.pos += 1;
    } else {
      cursor.pos += 1;
      break;
    }
  }
  return `[\n${items.join(",\n")}\n${pad(indentLevel)}]`;
}

function formatJsonObject(cursor: JsonCursor, depth: number, indentLevel: number): string {
  cursor.pos += 1;
  skipWs(cursor);
  if (cursor.text[cursor.pos] === "}") {
    cursor.pos += 1;
    return "{}";
  }
  const entries: string[] = [];
  const childIndent = pad(indentLevel + 1);
  while (cursor.pos < cursor.text.length) {
    skipWs(cursor);
    const keyToken = readStringToken(cursor);
    skipWs(cursor);
    cursor.pos += 1;
    skipWs(cursor);
    const valueText = formatJsonValue(cursor, depth + 1, indentLevel + 1);
    entries.push(`${childIndent}${keyToken}: ${valueText}`);
    skipWs(cursor);
    if (cursor.text[cursor.pos] === ",") {
      cursor.pos += 1;
    } else {
      cursor.pos += 1;
      break;
    }
  }
  return `{\n${entries.join(",\n")}\n${pad(indentLevel)}}`;
}

function formatJsonValue(cursor: JsonCursor, depth: number, indentLevel: number): string {
  skipWs(cursor);
  const ch = cursor.text[cursor.pos];
  if (ch === "{") return formatJsonObject(cursor, depth, indentLevel);
  if (ch === "[") return formatJsonArray(cursor, depth, indentLevel);
  if (ch === '"') return formatStringToken(readStringToken(cursor), depth, indentLevel);
  return readPrimitiveToken(cursor);
}

/** Expands nested JSON object/array strings in pretty-printed JSON while preserving raw numeric literals and prototype-named keys verbatim. */
export function formatEventJson(value: unknown): {
  readonly formatted: string;
  readonly raw: string;
  readonly hasExpanded: boolean;
} {
  const raw = JSON.stringify(value, null, 2);
  const cursor: JsonCursor = { text: raw, pos: 0 };
  const formatted = formatJsonValue(cursor, 0, 0);
  return { formatted, raw, hasExpanded: formatted !== raw };
}
