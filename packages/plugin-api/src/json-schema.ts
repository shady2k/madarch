// Reserved keys are not data fields in the closed dictionary profile.
export const JSON_DICTIONARY_PATTERN = String.raw`^(?!(?:__proto__|constructor|prototype)(?![\s\S]))[\s\S]*$`;
export const MAX_JSON_DEPTH = 64;

const closedObject = { type: "object", additionalProperties: false } as const;

export function jsonDictionary<T>(value: T) {
  return { ...closedObject, patternProperties: { [JSON_DICTIONARY_PATTERN]: value } } as const;
}

export function jsonValueRef(depth = MAX_JSON_DEPTH) {
  return { $ref: `#/definitions/jsonValue${String(depth)}` } as const;
}

function valueAt(depth: number) {
  const child = depth === 0 ? { type: "null" } : jsonValueRef(depth - 1);
  return {
    anyOf: [
      { type: "null" },
      { type: "boolean" },
      { type: "string" },
      { type: "number" },
      { type: "array", items: child, ...(depth === 0 ? { maxItems: 0 } : {}) },
      depth === 0 ? closedObject : jsonDictionary(child),
    ],
  } as const;
}

export function jsonValueDefinitions(maxDepth = MAX_JSON_DEPTH) {
  return Object.fromEntries(
    Array.from({ length: maxDepth + 1 }, (_, depth) => [`jsonValue${String(depth)}`, valueAt(depth)] as const),
  );
}
