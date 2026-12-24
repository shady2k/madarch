type Validate = (schema: unknown, path: string, atRoot: boolean) => void;

// Raw fragment names only: no URI encoding, pointer escapes, or nested targets.
const DEFINITION_NAME = /^[A-Za-z_][A-Za-z0-9_-]*(?![\s\S])/u;
const RESERVED_NAMES = new Set(["__proto__", "constructor", "prototype"]);
const PREFIX = "#/definitions/";

function isSimpleName(name: string): boolean {
  return DEFINITION_NAME.test(name) && !RESERVED_NAMES.has(name);
}

function readDefinitions(raw: unknown, path: string): ReadonlyMap<string, unknown> {
  if (raw === undefined) return new Map();
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${path} must be an object map`);
  const entries = Object.entries(raw as Record<string, unknown>);
  for (const [name] of entries) {
    if (!isSimpleName(name)) throw new Error(`${path}.${name} must use a simple definition name`);
  }
  return new Map(entries);
}

function targetName(ref: unknown, path: string): string {
  if (typeof ref === "string" && ref.startsWith(PREFIX)) {
    const name = ref.slice(PREFIX.length);
    if (isSimpleName(name)) return name;
  }
  throw new Error(`${path} must reference a simple local #/definitions/ name`);
}

export function createReferences(raw: unknown, path: string, validate: Validate) {
  const definitions = readDefinitions(raw, path);
  const visiting = new Set<string>();
  // A definition checked as a child may still be forbidden in root position.
  const passed = { root: new Set<string>(), child: new Set<string>() };

  function check(name: string, atRoot: boolean, origin: string): void {
    if (!definitions.has(name)) throw new Error(`${origin} references missing definition ${name}`);
    if (visiting.has(name)) throw new Error(`${origin} has a cyclic reference to ${name}`);
    const done = atRoot ? passed.root : passed.child;
    if (done.has(name)) return;
    visiting.add(name);
    validate(definitions.get(name), `${path}.${name}`, atRoot);
    visiting.delete(name);
    done.add(name);
  }

  return {
    follow(ref: unknown, origin: string, atRoot: boolean) {
      check(targetName(ref, origin), atRoot, origin);
    },
    checkAll() {
      for (const name of definitions.keys()) check(name, false, `${path}.${name}`);
    },
  };
}
