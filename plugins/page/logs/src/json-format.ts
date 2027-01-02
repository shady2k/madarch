const MAX_STRING_DEPTH = 12;
const MAX_CONTAINER_DEPTH = 32;

type RawJsonValue = { readonly rawJSON: string };
type JsonContainer = readonly JsonNode[] | { readonly [key: string]: JsonNode };
type JsonNode = string | number | boolean | null | RawJsonValue | JsonContainer;
type JsonApiWithRaw = {
  parse: (
    text: string,
    reviver?: (key: string, value: JsonNode, context?: { source?: string }) => JsonNode,
  ) => JsonNode;
  rawJSON?: (text: string) => RawJsonValue;
  isRawJSON?: (value: JsonNode) => boolean;
};

const jsonApi: JsonApiWithRaw = JSON;

const isRawJsonValue = (value: JsonNode): boolean =>
  typeof jsonApi.isRawJSON === "function" && jsonApi.isRawJSON(value);

const isJsonContainer = (trimmed: string): boolean =>
  (trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"));

const OPEN_BRACKETS = new Set([0x7b, 0x5b]);
const CLOSE_BRACKETS = new Set([0x7d, 0x5d]);

/** Advances index past a double-quoted JSON string literal without recursion. */
function skipJsonString(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length) {
    const ch = text.charCodeAt(i);
    if (ch === 0x5c) {
      i += 2;
      continue;
    }
    if (ch === 0x22) return i;
    i += 1;
  }
  return text.length;
}

/** Iterative linear scan guarding nested container depth without recursion. */
function exceedsContainerDepth(text: string, maxDepth: number): boolean {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 0x22) {
      i = skipJsonString(text, i);
    } else if (OPEN_BRACKETS.has(ch)) {
      depth += 1;
      if (depth > maxDepth) return true;
    } else if (CLOSE_BRACKETS.has(ch)) {
      depth = Math.max(0, depth - 1);
    }
  }
  return false;
}

const canPreserveRawNumbers = (): boolean =>
  typeof jsonApi.rawJSON === "function" && typeof jsonApi.isRawJSON === "function";

function parseJsonPreservingNumbers(text: string): JsonNode {
  const rawJson = jsonApi.rawJSON;
  if (typeof rawJson !== "function" || typeof jsonApi.isRawJSON !== "function") return null;
  return jsonApi.parse(text, (_key, value, context) =>
    typeof value === "number" && context?.source !== undefined ? rawJson(context.source) : value,
  );
}

function parseNestedJsonString(value: string, depth: number): JsonContainer | null {
  if (depth >= MAX_STRING_DEPTH) return null;
  const trimmed = value.trim();
  if (!isJsonContainer(trimmed) || exceedsContainerDepth(trimmed, MAX_CONTAINER_DEPTH)) return null;
  try {
    const parsed = parseJsonPreservingNumbers(trimmed);
    return parsed !== null && typeof parsed === "object" && !isRawJsonValue(parsed) ? (parsed as JsonContainer) : null;
  } catch {
    return null;
  }
}

function defineOwnDataProperty(target: Record<string, JsonNode>, key: string, value: JsonNode): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

type WorkFrame =
  | {
      readonly kind: "array";
      readonly source: readonly JsonNode[];
      readonly target: JsonNode[];
      readonly depth: number;
    }
  | {
      readonly kind: "object";
      readonly source: { readonly [key: string]: JsonNode };
      readonly target: Record<string, JsonNode>;
      readonly depth: number;
    };

function cloneContainer(
  value: JsonContainer | RawJsonValue,
  depth: number,
  stack: WorkFrame[],
  active: WeakSet<object>,
): JsonNode {
  if (isRawJsonValue(value) || depth >= MAX_CONTAINER_DEPTH || active.has(value)) return value;
  active.add(value);
  if (Array.isArray(value)) {
    const source = value as readonly JsonNode[];
    const target = new Array<JsonNode>(source.length);
    stack.push({ kind: "array", source, target, depth });
    return target;
  }
  const target = Object.create(null) as Record<string, JsonNode>;
  stack.push({ kind: "object", source: value as { readonly [key: string]: JsonNode }, target, depth });
  return target;
}

function expandChild(value: JsonNode, depth: number, stack: WorkFrame[], active: WeakSet<object>): JsonNode {
  if (typeof value === "string") {
    const parsed = canPreserveRawNumbers() ? parseNestedJsonString(value, depth) : null;
    return parsed ? cloneContainer(parsed, depth + 1, stack, active) : value;
  }
  if (value !== null && typeof value === "object") {
    return cloneContainer(value, depth + 1, stack, active);
  }
  return value;
}

function expandJsonIterative(root: JsonNode): JsonNode {
  const stack: WorkFrame[] = [];
  const active = new WeakSet();
  const result = expandChild(root, 0, stack, active);
  for (let frame = stack.pop(); frame !== undefined; frame = stack.pop()) {
    if (frame.kind === "array") {
      for (const [i, item] of frame.source.entries()) {
        frame.target[i] = expandChild(item, frame.depth, stack, active);
      }
    } else {
      for (const [key, item] of Object.entries(frame.source)) {
        defineOwnDataProperty(frame.target, key, expandChild(item, frame.depth, stack, active));
      }
    }
  }
  return result;
}

/** Expands nested JSON object/array strings via native JSON.parse/rawJSON/stringify while bounding depth iteratively. */
export function formatEventJson(raw: string): {
  readonly formatted: string;
  readonly raw: string;
  readonly hasExpanded: boolean;
} {
  const unchanged = { formatted: raw, raw, hasExpanded: false };
  if (!canPreserveRawNumbers() || exceedsContainerDepth(raw, MAX_CONTAINER_DEPTH)) return unchanged;
  try {
    const value = parseJsonPreservingNumbers(raw);
    const formatted = JSON.stringify(expandJsonIterative(value), null, 2);
    return { formatted, raw, hasExpanded: formatted !== raw };
  } catch {
    return unchanged;
  }
}
