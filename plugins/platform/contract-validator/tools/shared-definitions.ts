// Only visit schema positions; enum data and dictionary/property names are not schema nodes.
type Schema = Readonly<Record<string, unknown>>;
const LOCAL_PREFIX = "#/definitions/";
const MAP_KEYS = new Set(["properties", "patternProperties"]);

function rewrite(schema: Schema, resolve: (name: string) => string): Schema {
  if (typeof schema.$ref === "string") return { $ref: resolve(schema.$ref.slice(LOCAL_PREFIX.length)) };
  return Object.fromEntries(
    Object.entries(schema).map(([key, value]) => {
      if (MAP_KEYS.has(key)) {
        return [
          key,
          Object.fromEntries(
            Object.entries(value as Record<string, Schema>).map(([name, child]) => [name, rewrite(child, resolve)]),
          ),
        ];
      }
      if (key === "items") return [key, rewrite(value as Schema, resolve)];
      if (key === "anyOf") return [key, (value as readonly Schema[]).map((child) => rewrite(child, resolve))];
      return [key, value];
    }),
  );
}

export function shareDefinitions(register: (id: string, schema: Schema) => void) {
  const shared = new Map<string, string>();
  return (schema: Schema): Schema => {
    // The closed profile has already checked that these references are local, present and acyclic.
    const { definitions, ...root } = schema;
    if (!definitions) return root;
    const local = new Map(Object.entries(definitions as Record<string, Schema>));
    const resolved = new Map<string, string>();
    function resolve(name: string): string {
      const cached = resolved.get(name);
      if (cached !== undefined) return cached;
      const definition = local.get(name);
      if (!definition) throw new Error(`Missing validated definition: ${name}`);
      const rewritten = rewrite(definition, resolve);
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
