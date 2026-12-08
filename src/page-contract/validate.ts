/**
 * The template validator (decision 0036, sections 6 and 9): a YAML document judged against a JSON Schema from
 * `schema.ts`, where every finding names the file and the line the offending node stands on, so a product author reads
 * the message beside the key that caused it.
 *
 * The judgement is Ajv's, the schema compiled once per schema and every keyword of the dialect enforced — `minimum` and
 * `oneOf` beside the ones a hand-written walk would know. What stays here is the half Ajv cannot do: a `yaml` node keeps
 * the range it was read from and a value has none, so the `instancePath` of each refusal is walked back into the
 * document to the node that stands there, and the message is written beside that node's line (ALX-3175).
 */
import Ajv2020, { type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { isMap, isScalar, isSeq, type Document, type Node, type Pair } from 'yaml';

/** One refusal of a template: the file, the 1-based line, the dot path of the node and what is wrong. */
export interface TemplateFinding {
  readonly file: string;
  readonly line: number;
  readonly path: string;
  readonly message: string;
}

type JsonSchema = Readonly<Record<string, unknown>>;

/**
 * The one Ajv of the process: a schema compiles the first time a document judged by it arrives, and every later document
 * reuses that validator. `allErrors` reports every refusal of one document in one pass. `strictRequired` stands down
 * because the `oneOf` shapes of a component name the property they read by `required` alone, the property itself being
 * declared once beside the shapes (a relation reads `path`, or `sources` with the columns it draws).
 */
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, validateFormats: true });
addFormats(ajv);

/** The compiled validator of each schema object: `schema.ts` hands out the same object for the same schema. */
const compiled = new WeakMap<object, ValidateFunction>();

function validatorFor(schema: JsonSchema): ValidateFunction {
  const held = compiled.get(schema);
  if (held !== undefined) return held;
  const built = ajv.compile(schema as object);
  compiled.set(schema, built);
  return built;
}

/** The 1-based line a byte offset of the document stands on. */
function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let at = 0; at < offset && at < text.length; at += 1) if (text.charCodeAt(at) === 10) line += 1;
  return line;
}

/** The range start of a node, or the document's own start when the node was made by nobody (a default). */
function startOf(node: Node | null | undefined): number {
  return node?.range?.[0] ?? 0;
}

/**
 * Every node of one document by the JSON Pointer Ajv names a value with. A map's own keys are held beside its values,
 * so a key the schema does not take is refused at the key's line rather than at the line of the map that holds it.
 */
interface Places {
  readonly values: Map<string, Node>;
  readonly keys: Map<string, Node>;
}

function pointerOf(parent: string, name: string | number): string {
  return `${parent}/${String(name).replaceAll('~', '~0').replaceAll('/', '~1')}`;
}

function segmentsOf(pointer: string): string[] {
  if (pointer === '') return [];
  return pointer.slice(1).split('/').map((one) => one.replaceAll('~1', '/').replaceAll('~0', '~'));
}

function placesOf(root: Node): Places {
  const values = new Map<string, Node>([['', root]]);
  const keys = new Map<string, Node>();
  const walk = (node: Node, pointer: string): void => {
    if (isMap(node)) {
      for (const pair of node.items as Pair[]) {
        const at = pointerOf(pointer, isScalar(pair.key) ? String((pair.key as { value: unknown }).value) : '');
        keys.set(at, pair.key as Node);
        const value = pair.value as Node | null | undefined;
        // A key stated with no value stands on the key's own line, and the value it lacks is `null` to Ajv.
        values.set(at, value ?? (pair.key as Node));
        if (value !== null && value !== undefined) walk(value, at);
      }
      return;
    }
    if (!isSeq(node)) return;
    node.items.forEach((item, at) => {
      const place = pointerOf(pointer, at);
      values.set(place, item as Node);
      walk(item as Node, place);
    });
  };
  walk(root, '');
  return { values, keys };
}

/** The dot path a reader follows to a node of the document, as a finding names it: the section's, then the node's. */
function pathAt(prefix: string, pointer: string): string {
  return segmentsOf(pointer).reduce((held, one) => (held === '' ? one : `${held}.${one}`), prefix);
}

/** How a message names the node it refuses: the template itself, or the dot path a reader follows to it. */
function nameOf(path: string): string {
  return path === '' ? 'the template' : `"${path}"`;
}

/** What a scalar holds, named the way a schema names a type: `integer` is a number with no fraction. */
function typeName(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

/** The value Ajv judged at one instance path: the message states it beside what the schema takes. */
function valueAt(root: unknown, pointer: string): unknown {
  let held = root;
  for (const segment of segmentsOf(pointer)) {
    if (Array.isArray(held)) held = held[Number(segment)];
    else if (held !== null && typeof held === 'object') held = (held as Record<string, unknown>)[segment];
    else return undefined;
  }
  return held;
}

/** The subschema that states a keyword: Ajv's `schemaPath` is the pointer to the keyword inside the schema it judges by. */
function schemaAt(root: JsonSchema, schemaPath: string): JsonSchema {
  let held: unknown = root;
  for (const segment of segmentsOf(schemaPath.slice(1)).slice(0, -1)) {
    if (held === null || typeof held !== 'object') return {};
    held = (held as Record<string, unknown>)[segment];
  }
  return (held ?? {}) as JsonSchema;
}

const quoted = (one: unknown): string => JSON.stringify(one);

/** What a refusal says, in the words the findings have always used: the node, its value, and what the schema takes. */
function messageOf(error: ErrorObject, schema: JsonSchema, name: string, value: unknown): string {
  switch (error.keyword) {
    case 'type':
      return `${name} is ${typeName(value)}; the schema takes ${String(schema['type'])}`;
    case 'enum': {
      const values = Array.isArray(schema['enum']) ? (schema['enum'] as unknown[]) : [];
      return `${name} is ${JSON.stringify(value ?? typeName(value))}; the schema takes one of ${values.map(quoted).join(', ')}`;
    }
    case 'pattern':
      return `${name} is ${JSON.stringify(value)}; it does not match ${String(schema['pattern'])}`;
    case 'minItems':
      return `${name} holds ${String(Array.isArray(value) ? value.length : 0)} entries; it needs at least ${String(schema['minItems'])}`;
    case 'minProperties':
      return `${name} holds no entry; it needs at least ${String(schema['minProperties'])}`;
    case 'required': {
      const required = Array.isArray(schema['required']) ? (schema['required'] as unknown[]) : [];
      return `${name} names no "${String(error.params['missingProperty'])}": every template section and file names ${required.map(quoted).join(', ')}`;
    }
    case 'additionalProperties': {
      const properties = (schema['properties'] ?? {}) as Record<string, unknown>;
      return `${name} names "${String(error.params['additionalProperty'])}", which the schema does not hold: it takes ${Object.keys(properties).map(quoted).join(', ')}`;
    }
    case 'minimum':
      return `${name} is ${JSON.stringify(value)}; it needs at least ${String(schema['minimum'])}`;
    case 'maximum':
      return `${name} is ${JSON.stringify(value)}; it needs at most ${String(schema['maximum'])}`;
    case 'oneOf':
    case 'anyOf':
      return `${name} is none of the shapes the schema allows`;
    default:
      return `${name} ${error.message ?? `does not match ${error.keyword}`}`;
  }
}

/**
 * One YAML node against one schema from `schema.ts`: the findings name the file and the line the offending node stands on.
 * `path` is the dot path a reader follows to the node; the returned findings carry it beside the line. `document` is the
 * parse the node came from: a node holds no value of its own, and Ajv judges the value the document reads it as.
 */
export function validateNode(text: string, node: Node, schema: JsonSchema, file: string, document: Document, path = ''): TemplateFinding[] {
  const value = node.toJS(document as Document.Parsed);
  const validate = validatorFor(schema);
  if (validate(value)) return [];
  return findingsOf(validate.errors ?? [], schema, value, placesOf(node), text, file, path);
}

/**
 * Each refusal of Ajv translated into the finding that names the node it stands on. A value that fits none of the shapes
 * a `oneOf` allows is refused by the first shape's own refusals, one line per part of it the value lacks, which is how
 * this validator has always read such a value; a value that fits more than one shape has no such part and is refused as
 * none of them.
 */
function findingsOf(errors: readonly ErrorObject[], schema: JsonSchema, value: unknown, places: Places, text: string, file: string, prefix: string): TemplateFinding[] {
  const firstShape = new Map<string, string>();
  for (const error of errors) {
    if ((error.keyword === 'oneOf' || error.keyword === 'anyOf') && !firstShape.has(error.instancePath)) firstShape.set(error.instancePath, `${error.schemaPath}/0/`);
  }
  const answered = new Set<string>();
  for (const error of errors) {
    const first = firstShape.get(error.instancePath);
    if (first !== undefined && error.schemaPath.startsWith(first)) answered.add(error.instancePath);
  }
  const findings: TemplateFinding[] = [];
  const seen = new Set<string>();
  for (const error of errors) {
    const first = firstShape.get(error.instancePath);
    if (first !== undefined && !error.schemaPath.startsWith(first)) {
      // The choice's own refusal stands only when its first shape had nothing to say about the value.
      if (error.keyword !== 'oneOf' && error.keyword !== 'anyOf') continue;
      if (answered.has(error.instancePath)) continue;
    }
    // A node is refused once, by the first keyword it breaks, which is how the walk refused it: only a missing property
    // and a key the schema does not take are refused one by one, since a map may lack several.
    const named = error.keyword === 'required' ? error.params['missingProperty'] : error.keyword === 'additionalProperties' ? error.params['additionalProperty'] : undefined;
    const key = named === undefined ? error.instancePath : `${error.instancePath}|${error.keyword}:${String(named)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const place = error.keyword === 'additionalProperties'
      ? pointerOf(error.instancePath, String(error.params['additionalProperty']))
      : error.instancePath;
    const node = (error.keyword === 'additionalProperties' ? places.keys.get(place) ?? places.values.get(place) : places.values.get(place)) ?? places.values.get('');
    const at = pathAt(prefix, place);
    // A key the schema does not take is refused on the key's line, and the refusal names the map that states it.
    const name = nameOf(error.keyword === 'additionalProperties' ? pathAt(prefix, error.instancePath) : at);
    findings.push({
      file,
      line: lineAt(text, startOf(node)),
      path: at,
      message: messageOf(error, schemaAt(schema, error.schemaPath), name, valueAt(value, error.instancePath)),
    });
  }
  return findings;
}
