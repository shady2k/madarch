import { createHash } from 'node:crypto';
import { byCodePoint } from '../model/order.js';
import { valueAt } from '../page-contract/index.js';
import { entityAddress, type DiagramConstraint, type DiagramEndpoint } from '../page-contract/diagram-links.js';

interface Field extends DiagramEndpoint {
  readonly owner: string;
  readonly type?: string;
  readonly position?: number;
  readonly primaryKey?: boolean;
  readonly unique?: boolean;
  readonly nullable?: boolean;
}
interface Box extends DiagramEndpoint {
  readonly fields: Field[];
  readonly constraints: readonly unknown[];
}
interface Pair {
  readonly id: string;
  readonly from: Field;
  readonly to: Field;
  readonly position?: number;
  readonly evidence?: unknown;
}
interface Constraint {
  readonly id: string;
  readonly label?: string;
  readonly pairs: Pair[];
}
type Key = 'pk' | 'uk' | 'fk';
interface Attribute {
  readonly name: string;
  readonly type?: string;
  readonly key?: readonly Key[];
  readonly references?: string;
}

const stable = (prefix: string, ...parts: string[]): string =>
  `${prefix}_${createHash('sha256').update(JSON.stringify(parts)).digest('hex')}`;
const text = (data: unknown, path: string): string | undefined => {
  const value = valueAt(data, path);
  return typeof value === 'string' && value !== '' ? value : undefined;
};
const flag = (data: unknown, path: string): boolean | undefined => {
  const value = valueAt(data, path);
  return typeof value === 'boolean' ? value : undefined;
};
const position = (data: unknown, path: string): number | undefined => {
  const value = valueAt(data, path);
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};
const ordered = (a: number | undefined, b: number | undefined): number =>
  (a ?? Number.MAX_SAFE_INTEGER) - (b ?? Number.MAX_SAFE_INTEGER);

function identity(data: unknown): DiagramEndpoint {
  const id = text(data, 'id');
  const kind = text(data, 'kind');
  if (id === undefined || kind === undefined) throw new Error(`${import.meta.path}:75: a relation projection entity has no graph identity`);
  const label = text(data, 'label') ?? id;
  return { id, kind, label, name: text(data, 'name') ?? label };
}

function assemble(edges: readonly unknown[]) {
  const boxes = new Map<string, Box>();
  const fields = new Map<string, Field>();
  const links: unknown[] = [];
  for (const edge of edges) {
    const row = valueAt(edge, 'node');
    const rowType = valueAt(row, 'rowType');
    if (rowType === 'LINK') { links.push(row); continue; }
    const entity = valueAt(row, 'entity');
    const item = identity(entity);
    if (rowType === 'BOX') {
      const constraints = valueAt(entity, 'uniqueTuples');
      boxes.set(item.id, { ...item, fields: [], constraints: Array.isArray(constraints) ? constraints : [] });
    } else if (rowType === 'FIELD') {
      const owner = text(row, 'ownerId');
      if (owner === undefined) throw new Error(`${import.meta.path}:94: projected field ${item.id} has no owner`);
      fields.set(item.id, {
        ...item, owner, type: text(entity, 'type'), position: position(entity, 'position'),
        primaryKey: flag(entity, 'primaryKey'), nullable: flag(entity, 'nullable'), unique: flag(entity, 'unique'),
      });
    } else {
      throw new Error(`${import.meta.path}:100: invalid relation projection row type ${JSON.stringify(rowType)}`);
    }
  }
  for (const field of fields.values()) {
    const box = boxes.get(field.owner);
    if (box === undefined) throw new Error(`${import.meta.path}:105: projected field ${field.id} has no projected owner ${field.owner}`);
    box.fields.push(field);
  }
  const seen = new Set<string>();
  const constraints = new Map<string, Constraint>();
  const targets = new Map<string, Set<Field>>();
  for (const row of links) {
    const id = text(row, 'edgeId');
    const from = fields.get(text(row, 'fromId') ?? '');
    const to = fields.get(text(row, 'toId') ?? '');
    if (id === undefined || from === undefined || to === undefined) {
      throw new Error(`${import.meta.path}:116: projected link ${id ?? '(missing identity)'} has an incomplete column pair`);
    }
    if (seen.has(id)) continue;
    seen.add(id);
    const key = stable('fk', from.owner, to.owner, text(row, 'discriminator') ?? id);
    const group = constraints.get(key) ?? { id: key, label: text(row, 'label'), pairs: [] };
    group.pairs.push({ id, from, to, position: position(row, 'position'), evidence: valueAt(row, 'linkEvidence') });
    constraints.set(key, group);
    const referenced = targets.get(from.id) ?? new Set<Field>();
    referenced.add(to);
    targets.set(from.id, referenced);
  }
  return { boxes, constraints: [...constraints.values()], targets };
}

function attributesOf(box: Box, targets: ReadonlyMap<string, ReadonlySet<Field>>): Attribute[] {
  return box.fields.sort((a, b) => ordered(a.position, b.position) || byCodePoint(a.name, b.name) || byCodePoint(a.id, b.id)).map(field => {
    const possible = targets.get(field.id);
    const target = possible?.size === 1 ? possible.values().next().value : undefined;
    // The upstream syntax reserves the sole dot as a separator and supports one target per attribute.
    const references = target !== undefined && !target.name.includes('.') ? `${stable('entity', target.owner)}.${target.name}` : undefined;
    const key: Key[] = [];
    if (field.primaryKey === true) key.push('pk');
    if (field.unique === true) key.push('uk');
    if (references !== undefined) key.push('fk');
    const type = field.nullable === false ? [field.type, 'NOT NULL'].filter(Boolean).join(' ') : field.type;
    return { name: field.name, ...(type === undefined ? {} : { type }), ...(key.length === 0 ? {} : { key }), ...(references === undefined ? {} : { references }) };
  });
}

function uniqueTuple(box: Box, pairs: readonly Pair[]): boolean {
  if (pairs.some(pair => pair.from.unique === true)) return true;
  const ids = new Set(pairs.map(pair => pair.from.id));
  const primary = box.fields.filter(field => field.primaryKey === true);
  if (primary.length > 0 && primary.every(field => ids.has(field.id))) return true;
  // The extractor records table-level UNIQUE as a tuple. Only read that form when the names
  // make it unambiguous. The explicit per-field UK flags cover single-column constraints.
  if (box.fields.some(field => field.name.includes(', '))) return false;
  const names = new Set(pairs.map(pair => pair.from.name));
  return box.constraints.some(constraint => {
    const prefix = 'UNIQUE (';
    if (typeof constraint !== 'string' || !constraint.startsWith(prefix) || !constraint.endsWith(')')) return false;
    const fields = constraint.slice(prefix.length, -1).split(', ');
    return fields.length > 1 && fields.every(name => names.has(name));
  });
}

/** Derive the Archify input and the exact link list from the same complete projection. */
export function erdOf(edges: readonly unknown[], options: { title: string; lang: string; base: string; subject: string }) {
  const { boxes, constraints, targets } = assemble(edges);
  const link = (item: DiagramEndpoint): string => options.base + entityAddress(item.kind, item.id);
  const rows = [...boxes.values()].sort((a, b) => byCodePoint(a.label, b.label) || byCodePoint(a.id, b.id));
  const columns = Math.min(13, Math.max(1, Math.ceil(Math.sqrt(rows.length))));
  const overflow = rows.length > columns * 13;
  const links: Record<string, string> = {};
  const fields: Record<string, string[]> = {};
  let y = 40;
  let height = 0;
  let x = 32;
  const entities = rows.map((box, at) => {
    const id = stable('entity', box.id);
    links[id] = link(box);
    const attributes = attributesOf(box, targets);
    fields[id] = box.fields.map(link);
    // Room for the actual title and for name, type and all three key badges at the upstream legible sizes.
    const width = Math.max(240, box.label.length * 13 + 60, ...attributes.map(attribute => (attribute.name.length + (attribute.type?.length ?? 0)) * 11 + 108));
    const col = at % columns;
    if (overflow && col === 0 && at !== 0) { y += height + 64; height = 0; x = 32; }
    // Archify's native grid has 13 rows and columns. Its absolute position form keeps one complete input past that size.
    const placement = overflow ? { pos: [x, y] } : { row: Math.floor(at / columns), col };
    x += width + 96;
    height = Math.max(height, 36 + 20 * Math.max(1, attributes.length));
    return { id, label: box.label, width, attributes, ...placement };
  });

  const cards: { title: string; dot: string; items: string[] }[] = [];
  const cardLinks: string[] = [];
  const shown: DiagramConstraint[] = [];
  const relationships = [];
  constraints.sort((a, b) => byCodePoint(a.label ?? '', b.label ?? '') || byCodePoint(a.id, b.id));
  for (const constraint of constraints) {
    const pairs = constraint.pairs.sort((a, b) => ordered(a.position, b.position) || byCodePoint(a.id, b.id));
    const { from, to } = pairs[0]!;
    if (from.owner === options.subject || to.owner === options.subject) {
      const endpoint = (field: Field): DiagramEndpoint => ({
        id: field.id, kind: field.kind, name: field.name, label: `${boxes.get(field.owner)!.label}.${field.name}`,
      });
      shown.push({
        id: constraint.id, ...(constraint.label === undefined ? {} : { label: constraint.label }),
        pairs: pairs.map(pair => ({ from: endpoint(pair.from), to: endpoint(pair.to), evidence: pair.evidence })),
      });
    }
    if (from.owner === to.owner) {
      const table = boxes.get(from.owner)!;
      const title = constraint.label ?? (options.lang.startsWith('ru') ? 'Внешний ключ на эту же таблицу' : 'Self-referencing foreign key');
      cards.push({ title, dot: 'emerald', items: [pairs.map(pair => `${pair.from.name} → ${pair.to.name}`).join(', ')] });
      cardLinks.push(`${link(table)}?diagramLink=${constraint.id}`);
      continue;
    }
    const nullable = pairs.some(pair => pair.from.nullable === true) ? true
      : pairs.every(pair => pair.from.nullable === false) ? false : undefined;
    relationships.push({
      id: constraint.id, from: stable('entity', from.owner), to: stable('entity', to.owner),
      fromCardinality: uniqueTuple(boxes.get(from.owner)!, pairs) ? 'one' : 'many',
      toCardinality: 'one', fromOptional: true,
      ...(nullable === undefined ? {} : { toOptional: nullable }),
      ...(constraint.label === undefined ? {} : { label: constraint.label }),
    });
  }
  const document = {
    schema_version: 1, diagram_type: 'erd',
    meta: { title: options.title, locale: options.lang.startsWith('ru') ? 'ru' : 'en', feedback_links: false },
    entities, relationships, cards,
  };
  return { document, constraints: shown, links, fields, cardLinks };
}
