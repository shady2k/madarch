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

/** One subschema by the JSON Pointer segments that name it inside the schema it belongs to. */
function subschemaAt(root: JsonSchema, segments: readonly string[]): JsonSchema {
  let held: unknown = root;
  for (const segment of segments) {
    if (held === null || typeof held !== 'object') return {};
    held = (held as Record<string, unknown>)[segment];
  }
  return (held ?? {}) as JsonSchema;
}

/** The subschema that states a keyword: Ajv's `schemaPath` is the pointer to the keyword inside the schema it judges by. */
function schemaAt(root: JsonSchema, schemaPath: string): JsonSchema {
  return subschemaAt(root, segmentsOf(schemaPath.slice(1)).slice(0, -1));
}

const quoted = (one: unknown): string => JSON.stringify(one);

/** The shapes a failed choice fitted: `null` when none did, or the indices of the several that did. */
function passingOf(choice: ErrorObject): readonly number[] | null {
  const passing = choice.params['passingSchemas'];
  return Array.isArray(passing) ? (passing as number[]) : null;
}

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
    case 'anyOf': {
      const passing = error.params['passingSchemas'];
      // No shape fitted: this stands only where the shapes themselves had nothing to say about the value.
      if (!Array.isArray(passing)) return `${name} is none of the shapes the schema allows`;
      const shapes = (passing as number[]).map((at) => {
        const required = subschemaAt(schema, [...segmentsOf(error.schemaPath.slice(1)), String(at)])['required'];
        return Array.isArray(required) && required.length > 0 ? `(${required.map(quoted).join(', ')})` : '(any value)';
      });
      return `${name} fits ${String(passing.length)} of the shapes the schema allows, and the schema takes one: ${shapes.join(', ')}`;
    }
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
 * Each refusal of Ajv translated into the finding that names the node it stands on.
 *
 * A value that fits none of the shapes a `oneOf` allows is refused by the first shape's own refusals, one line per part
 * of it the value lacks, which is how this validator has always read such a value; a value that fits several shapes is
 * refused as fitting several. What the shapes say is the choice's business alone: a `required` or an
 * `additionalProperties` the schema states beside them belongs to the node itself and stands whatever the shapes said, so
 * a value that lacks the connection a relation reads *and* names a key no schema holds is refused for both (ALX-3175).
 */
function findingsOf(errors: readonly ErrorObject[], schema: JsonSchema, value: unknown, places: Places, text: string, file: string, prefix: string): TemplateFinding[] {
  const choices = new Map<string, ErrorObject>();
  for (const error of errors) {
    if ((error.keyword === 'oneOf' || error.keyword === 'anyOf') && !choices.has(error.instancePath)) choices.set(error.instancePath, error);
  }
  /** The choice a refusal belongs to, and the index of the shape that gave it: a refusal no shape gave belongs to the node. */
  const shapeOf = (error: ErrorObject): { readonly choice: ErrorObject; readonly shape: string } | undefined => {
    for (const choice of choices.values()) {
      const shapes = `${choice.schemaPath}/`;
      if (!error.schemaPath.startsWith(shapes)) continue;
      const shape = error.schemaPath.slice(shapes.length).split('/')[0] ?? '';
      return { choice, shape };
    }
    return undefined;
  };
  // The first shape's refusals are the ones that stand for a value fitting no shape, so a choice that already has one
  // stays silent about its own failure.
  const refused = new Set<string>();
  for (const error of errors) {
    const shape = shapeOf(error);
    if (shape !== undefined && shape.shape === '0') refused.add(shape.choice.instancePath);
  }
  const findings: TemplateFinding[] = [];
  const seen = new Set<string>();
  for (const error of errors) {
    const shape = shapeOf(error);
    if (shape !== undefined) {
      // A shape's own refusal stands only while no shape fits, and then only the first shape's stand.
      if (passingOf(shape.choice) !== null || shape.shape !== '0') continue;
    } else if ((error.keyword === 'oneOf' || error.keyword === 'anyOf') && refused.has(error.instancePath)) {
      // The choice's own refusal says the one thing no shape's refusal can: that several shapes fit the same value.
      continue;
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
