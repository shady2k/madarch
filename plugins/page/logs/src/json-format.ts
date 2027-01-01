type JsonFormatValue = object | string | number | boolean | bigint | symbol | null | undefined;

const MAX_STRING_DEPTH = 12;
const MAX_CONTAINER_DEPTH = 32;

type RawJsonValue = { readonly rawJSON: string };
type JsonApiWithRaw = {
  parse: (
    text: string,
    reviver?: (key: string, value: JsonFormatValue, context?: { source?: string }) => JsonFormatValue,
  ) => JsonFormatValue;
  rawJSON?: (text: string) => RawJsonValue;
  isRawJSON?: (value: JsonFormatValue) => boolean;
};

const jsonApi = JSON as JsonFormatValue as JsonApiWithRaw;

const isRawJsonValue = (value: JsonFormatValue): boolean =>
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

function parseJsonPreservingNumbers(text: string): JsonFormatValue {
  const rawJson = jsonApi.rawJSON;
  if (typeof rawJson !== "function" || typeof jsonApi.isRawJSON !== "function") return null;
  return jsonApi.parse(text, (_key, value, context) =>
    typeof value === "number" && context?.source !== undefined ? rawJson(context.source) : value,
  );
}

function parseNestedJsonString(value: string, depth: number): object | null {
  if (depth >= MAX_STRING_DEPTH) return null;
  const trimmed = value.trim();
  if (!isJsonContainer(trimmed) || exceedsContainerDepth(trimmed, MAX_CONTAINER_DEPTH)) return null;
  try {
    const parsed = parseJsonPreservingNumbers(trimmed);
    return parsed !== null && typeof parsed === "object" && !isRawJsonValue(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function defineOwnDataProperty(target: Record<string, JsonFormatValue>, key: string, value: JsonFormatValue): void {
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
      readonly source: readonly JsonFormatValue[];
      readonly target: JsonFormatValue[];
      readonly depth: number;
    }
  | {
      readonly kind: "object";
      readonly source: Record<string, JsonFormatValue>;
      readonly target: Record<string, JsonFormatValue>;
      readonly depth: number;
    };

function cloneContainer(value: object, depth: number, stack: WorkFrame[], active: WeakSet<object>): JsonFormatValue {
  if (isRawJsonValue(value) || depth >= MAX_CONTAINER_DEPTH || active.has(value)) return value;
  active.add(value);
  if (Array.isArray(value)) {
    const target: JsonFormatValue[] = new Array<JsonFormatValue>(value.length);
    stack.push({ kind: "array", source: value, target, depth });
    return target;
  }
  const target = Object.create(null) as Record<string, JsonFormatValue>;
  stack.push({ kind: "object", source: value as Record<string, JsonFormatValue>, target, depth });
  return target;
}

function expandChild(
  value: JsonFormatValue,
  depth: number,
  stack: WorkFrame[],
  active: WeakSet<object>,
): JsonFormatValue {
  if (typeof value === "string") {
    const parsed = canPreserveRawNumbers() ? parseNestedJsonString(value, depth) : null;
    return parsed ? cloneContainer(parsed, depth + 1, stack, active) : value;
  }
  if (value !== null && typeof value === "object") {
    return cloneContainer(value, depth + 1, stack, active);
  }
  return value;
}

function expandJsonIterative(root: JsonFormatValue): JsonFormatValue {
  const stack: WorkFrame[] = [];
  const active = new WeakSet();
  const result = expandChild(root, 0, stack, active);
  for (let frame = stack.pop(); frame !== undefined; frame = stack.pop()) {
    if (frame.kind === "array") {
      for (let i = 0; i < frame.source.length; i++) {
        frame.target[i] = expandChild(frame.source[i], frame.depth, stack, active);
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
export function formatEventJson(value: JsonFormatValue): {
  readonly formatted: string;
  readonly raw: string;
  readonly hasExpanded: boolean;
} {
  const raw = JSON.stringify(value, null, 2);
  const expanded = expandJsonIterative(value);
  const formatted = JSON.stringify(expanded, null, 2);
  return { formatted, raw, hasExpanded: formatted !== raw };
}
