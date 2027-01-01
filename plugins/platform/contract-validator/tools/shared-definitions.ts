// Only visit schema positions; enum data and dictionary/property names are not schema nodes.
import { isJsonArray, isJsonObject, type JsonData, type JsonObject } from "../src/json-data.ts";
const LOCAL_PREFIX = "#/definitions/";
const MAP_KEYS = new Set(["properties", "patternProperties"]);

function requireObject(value: JsonData | undefined): JsonObject {
  if (!isJsonObject(value)) throw new Error("Expected a validated schema object");
  return value;
}

function requireArray(value: JsonData | undefined): readonly JsonData[] {
  if (!isJsonArray(value)) throw new Error("Expected a validated schema array");
  return value;
}

function rewrite(schema: JsonObject, resolve: (name: string) => string): JsonObject {
  if (typeof schema.$ref === "string") return { $ref: resolve(schema.$ref.slice(LOCAL_PREFIX.length)) };
  return Object.fromEntries(
    Object.entries(schema).map(([key, value]) => {
      if (MAP_KEYS.has(key)) {
        return [
          key,
          Object.fromEntries(
            Object.entries(requireObject(value)).map(([name, child]) => [name, rewrite(requireObject(child), resolve)]),
          ),
        ];
      }
      if (key === "items") return [key, rewrite(requireObject(value), resolve)];
      if (key === "anyOf") return [key, requireArray(value).map((child) => rewrite(requireObject(child), resolve))];
      return [key, value];
    }),
  );
}

export function shareDefinitions(register: (id: string, schema: JsonObject) => void) {
  const shared = new Map<string, string>();
  return (schema: JsonObject): JsonObject => {
    // The closed profile has already checked that these references are local, present and acyclic.
    const { definitions, ...root } = schema;
    if (!definitions) return root;
    const local = new Map(Object.entries(requireObject(definitions)));
    const resolved = new Map<string, string>();
    function resolve(name: string): string {
      const cached = resolved.get(name);
      if (cached !== undefined) return cached;
      const definition = local.get(name);
      if (!definition) throw new Error(`Missing validated definition: ${name}`);
      const rewritten = rewrite(requireObject(definition), resolve);
      const key = JSON.stringify(rewritten);
      let id = shared.get(key);
      if (id === undefined) {
        id = `https://madarch.invalid/contract-definition/${String(shared.size)}`;
        register(id, rewritten);
        shared.set(key, id);
      }
      resolved.set(name, id);
      return id;
    }
    return rewrite(root, resolve);
  };
}
