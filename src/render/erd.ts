import { createHash } from 'node:crypto';
import { byCodePoint } from '../model/order.js';
import { raise } from '../model/raise.js';
import { valueAt } from '../page-contract/index.js';
import { entityAddress, type DiagramConstraint, type DiagramEndpoint } from '../page-contract/diagram-links.js';
// Vendored Archify ESM has no TypeScript declarations.
// @ts-expect-error TS7016
import { textUnits as archifyTextUnits } from '../../vendor/archify/renderers/shared/utils.mjs';
// @ts-expect-error TS7016
import { DEFAULT_ER_GRID, entityHeight as archifyEntityHeight } from '../../vendor/archify/renderers/erd/grid.mjs';
// @ts-expect-error TS7016
import { nodeTextFit } from '../../vendor/archify/renderers/shared/text-fit.mjs';

const textUnits: (text: string) => number = archifyTextUnits;
const grid: { entityW: number; origin: [number, number]; headerH: number; rowH: number } = DEFAULT_ER_GRID;
const entityHeight: (entity: { attributes: Attribute[] }, metrics: typeof grid) => number = archifyEntityHeight;
const widthFactor: number = nodeTextFit.widthFactor;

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
  readonly trail?: unknown;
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
  readonly onDelete?: string;
  readonly onUpdate?: string;
  readonly pairs: Pair[];
}
type Key = 'pk' | 'uk' | 'fk';
interface Attribute {
  readonly name: string;
  readonly type?: string;
  readonly key?: readonly Key[];
  readonly references?: string;
}
type Side = 'left' | 'right' | 'top' | 'bottom';
interface Placement {
  readonly row: number;
  readonly col: number;
  readonly width: number;
  readonly height: number;
  readonly used: Record<Side, number>;
}

// Archify leaves 16 units at the corners and uses a minimum spread of 16
// (its 14-unit glyph plus stroke) for automatic ERD ports.
const portCapacity = (extent: number): number => 1 + Math.floor(Math.max(0, extent - 32) / 16);
const opposite: Readonly<Record<Side, Side>> = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };

function takeSide(entity: Placement, preferred: Side, toward: Placement): Side {
  const horizontal = preferred === 'left' || preferred === 'right';
  const alternate: Side = horizontal ? (toward.row < entity.row ? 'top' : 'bottom')
    : (toward.col < entity.col ? 'left' : 'right');
  const choices = [preferred, alternate, opposite[alternate], opposite[preferred]];
  const side = choices.find(option => entity.used[option] < portCapacity(option === 'left' || option === 'right' ? entity.height : entity.width));
  if (side === undefined) raise('Archify ERD has no available relationship port');
  entity.used[side]++;
  return side;
}

function measuredWidth(label: string, attributes: readonly Attribute[]): number {
  // Use the renderer's text metrics for absolute positions or when a long
  // title needs a wider box. Ordinary grid rows are measured by Archify.
  const title = 42 + textUnits(label) * 13 * widthFactor;
  const keyWidth = Math.max(30, ...attributes.map(attribute => (attribute.key?.length ?? 0) * 25));
  const rows = attributes.map(({ name, type }) => 24 + keyWidth + textUnits(name) * 11 * widthFactor
    + (type === undefined ? 0 : 8 + textUnits(type) * 10.5 * widthFactor));
  return Math.ceil(Math.max(grid.entityW, title, ...rows));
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
      boxes.set(item.id, { ...item, fields: [], constraints: Array.isArray(constraints) ? constraints : [], trail: valueAt(entity, 'trail') });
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
    const group = constraints.get(key) ?? { id: key, label: text(row, 'label'), onDelete: text(row, 'onDelete'), onUpdate: text(row, 'onUpdate'), pairs: [] };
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

function spreadParallelNeighbours(
  boxes: Box[], columns: number, subject: string, neighbourCounts: ReadonlyMap<string, number>,
): void {
  const focus = boxes.findIndex(box => box.id === subject);
  if (focus < 0 || columns < 2) return;
  const column = focus % columns;
  let bestGain = 0;
  let swap: [number, number] | undefined;
  for (let index = column; index < boxes.length; index += columns) {
    const count = neighbourCounts.get(boxes[index]!.id) ?? 0;
    if (count < 2) continue;
    const rowStart = index - column;
    for (const adjacent of [index - 1, index + 1]) {
      if (adjacent < rowStart || adjacent >= rowStart + columns || adjacent >= boxes.length) continue;
      const gain = count - (neighbourCounts.get(boxes[adjacent]!.id) ?? 0);
      if (gain <= bestGain) continue;
      bestGain = gain;
      swap = [index, adjacent];
    }
  }
  // Several straight vertical routes share a narrow strip for their labels.
  // Give the busiest parallel group a column gap before Archify routes it.
  if (swap !== undefined) {
    const [from, to] = swap;
    [boxes[from], boxes[to]] = [boxes[to]!, boxes[from]!];
  }
}

/** Derive the Archify input and the exact link list from the same complete projection. */
export function erdOf(edges: readonly unknown[], options: { title: string; lang: string; base: string; subject: string; hideIsolated?: boolean }) {
  const { boxes, constraints, targets } = assemble(edges);
  const link = (item: DiagramEndpoint): string => options.base + entityAddress(item.kind, item.id);
  const connected = new Set(constraints.flatMap(({ pairs }) => pairs.flatMap(({ from, to }) => [from.owner, to.owner])));
  const isolatedCount = boxes.size - connected.size;
  const singleIsolated = boxes.size === 1 && isolatedCount === 1;
  const rows = [...boxes.values()].filter(box => !options.hideIsolated || connected.has(box.id)).sort((a, b) => byCodePoint(a.label, b.label) || byCodePoint(a.id, b.id));
  const columns = Math.min(13, Math.max(1, Math.ceil(Math.sqrt(rows.length))));
  const overflow = rows.length > columns * 13;
  const links: Record<string, string> = {};
  const fields: Record<string, string[]> = {};
  const placements = new Map<string, Placement>();
  const ends = new Map<string, number>();
  const neighbourCounts = new Map<string, number>();
  for (const { pairs } of constraints) {
    const { from, to } = pairs[0]!;
    if (from.owner === to.owner) continue;
    for (const owner of [from.owner, to.owner]) ends.set(owner, (ends.get(owner) ?? 0) + 1);
    const neighbour = from.owner === options.subject ? to.owner : to.owner === options.subject ? from.owner : undefined;
    if (neighbour !== undefined) neighbourCounts.set(neighbour, (neighbourCounts.get(neighbour) ?? 0) + 1);
  }
  spreadParallelNeighbours(rows, columns, options.subject, neighbourCounts);
  let [x, y] = grid.origin;
  let height = 0;
  const entities = rows.map((box, at) => {
    const id = stable('entity', box.id);
    links[id] = link(box);
    const attributes = attributesOf(box, targets);
    fields[id] = box.fields.map(link);
    const col = at % columns;
    const row = Math.floor(at / columns);
    const boxHeight = entityHeight({ attributes }, grid);
    const topOrBottom = Math.ceil(((ends.get(box.id) ?? 0) - 2 * portCapacity(boxHeight)) / 2);
    const portWidth = 32 + 16 * (topOrBottom - 1);
    const explicit = overflow || portWidth > grid.entityW || 42 + textUnits(box.label) * 13 * widthFactor > grid.entityW;
    const width = explicit ? Math.max(measuredWidth(box.label, attributes), portWidth) : grid.entityW;
    placements.set(box.id, { row, col, width, height: boxHeight, used: { left: 0, right: 0, top: 0, bottom: 0 } });
    if (overflow && col === 0 && at !== 0) { y += height + 64; height = 0; x = grid.origin[0]; }
    // Archify's native grid has 13 rows and columns. Its absolute position form keeps one complete input past that size.
    const placement = overflow ? { pos: [x, y] } : { row, col };
    x += width + 96;
    height = Math.max(height, boxHeight);
    return { id, label: box.label, ...(explicit ? { width } : {}), attributes, ...placement };
  });

  const cards: { title: string; dot: string; items: string[] }[] = [];
  const cardLinks: string[] = [];
  const shown: DiagramConstraint[] = [];
  const relationships = [];
  const unknownTo: string[] = [];
  constraints.sort((a, b) => byCodePoint(a.label ?? '', b.label ?? '') || byCodePoint(a.id, b.id));
  for (const constraint of constraints) {
    const pairs = constraint.pairs.sort((a, b) => ordered(a.position, b.position) || byCodePoint(a.id, b.id));
    const { from, to } = pairs[0]!;
    if (from.owner === options.subject || to.owner === options.subject) {
      const endpoint = (field: Field): DiagramEndpoint => ({
        id: field.id, kind: field.kind, name: field.name, label: `${boxes.get(field.owner)!.label}.${field.name}`,
      });
      shown.push({
        id: constraint.id,
        direction: from.owner === to.owner ? 'self' : from.owner === options.subject ? 'outgoing' : 'incoming',
        ...(constraint.label === undefined ? {} : { label: constraint.label }),
        ...(constraint.onDelete === undefined ? {} : { onDelete: constraint.onDelete }),
        ...(constraint.onUpdate === undefined ? {} : { onUpdate: constraint.onUpdate }),
        pairs: pairs.map(pair => {
          const sourceTrail = pair.evidence == null ? undefined : boxes.get(pair.from.owner)?.trail;
          return {
            from: endpoint(pair.from), to: endpoint(pair.to), evidence: pair.evidence,
            ...(sourceTrail === undefined ? {} : { sourceTrail }),
          };
        }),
      });
    }
    if (from.owner === to.owner) {
      const table = boxes.get(from.owner)!;
      const title = constraint.label ?? (options.lang.startsWith('ru') ? 'Внешний ключ на эту же таблицу' : 'Self-referencing foreign key');
      cards.push({ title, dot: 'emerald', items: [pairs.map(pair => `${table.label}.${pair.from.name} → ${table.label}.${pair.to.name}`).join(', ')] });
      cardLinks.push(`${link(table)}?diagramLink=${constraint.id}`);
      continue;
    }
    const nullable = pairs.some(pair => pair.from.nullable === true) ? true
      : pairs.every(pair => pair.from.nullable === false) ? false : undefined;
    const source = placements.get(from.owner)!;
    const target = placements.get(to.owner)!;
    const preferred = source.col < target.col ? 'right' : source.col > target.col ? 'left'
      : source.row < target.row ? 'bottom' : 'top';
    const fromSide = takeSide(source, preferred, target);
    const toSide = takeSide(target, opposite[preferred], source);
    const unknown = options.lang.startsWith('ru') ? 'минимум неизвестен' : 'minimum unknown';
    const label = nullable === undefined ? [constraint.label, unknown].filter(Boolean).join(' · ') : constraint.label;
    if (nullable === undefined) unknownTo.push(constraint.id);
    relationships.push({
      id: constraint.id, from: stable('entity', from.owner), to: stable('entity', to.owner),
      fromSide, toSide,
      fromCardinality: (uniqueTuple(boxes.get(from.owner)!, pairs) ? 'one' : 'many') as 'one' | 'many',
      toCardinality: 'one' as const, fromOptional: true,
      ...(nullable === undefined ? {} : { toOptional: nullable }),
      ...(label === undefined ? {} : { label }),
    });
  }
  const document = {
    schema_version: 1, diagram_type: 'erd',
    meta: { title: options.title, locale: options.lang.startsWith('ru') ? 'ru' : 'en', feedback_links: false },
    entities, relationships, cards,
  };
  return { document, constraints: shown, links, fields, cardLinks, unknownTo, isolatedCount, singleIsolated };
}
