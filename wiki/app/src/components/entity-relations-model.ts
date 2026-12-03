/**
 * The generic entity-relations picture (decision 0036, section 7; the architect's contract of madarch-47vw.18): entities
 * as boxes, each holding its own rows, and directed links between them. The section's parameters declare where the rows
 * stand in the data the graph answered; this module reads that declaration and joins the rows by identity — one pass over
 * the nodes, one over the rows, one over the links — so a picture costs what its data costs and never a read per node.
 *
 * Nothing here knows what a table, a column or a foreign key is: a row names an entity (`id`, `kind`, `label`), and an
 * end of a link names either an entity or one of the rows inside a box. A link whose end the answer does not hold is not
 * dropped quietly: the model counts it, and the picture says how many it could not draw.
 */
import { titleIn, valueAt, type LocalizedText } from '../../../../src/page-contract/index.js';

/** One row inside a box: a column of a table, a message of a channel. */
export interface RelationField {
  readonly id: string;
  /** The entity kind the row is, when the graph says one: the row then walks to its page. */
  readonly kind: string;
  readonly label: string;
  /** The words the row is marked with (`PK`, `NOT NULL`, `UNIQUE`), as the template read them. */
  readonly marks: readonly string[];
}

/** One box of the picture. */
export interface RelationNode {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly fields: readonly RelationField[];
}

/** One end of a link: a box, or a row inside one. */
export interface RelationEnd {
  readonly node: string;
  readonly field?: string;
}

/** One directed link of the picture. */
export interface RelationEdge {
  readonly from: RelationEnd;
  readonly to: RelationEnd;
  readonly label?: string;
  /**
   * The edge's own identity, when the answer names one: two constraints between the same two entities are two links, and
   * the picture draws both. Only the same id answered twice is one link (madarch-47vw.18).
   */
  readonly id?: string;
  readonly group?: string;
  readonly position?: number;
  readonly evidence?: unknown;
}

/** What the data held and the picture cannot draw, so the page says it instead of showing a smaller picture silently. */
export interface RelationMissing {
  /** Rows with no identity of their own: an entity without an id is not a box and not a row. */
  readonly rows: number;
  /** Links with an end the answer does not hold. */
  readonly edges: number;
  /** Lists the answer cut short: a connection whose page says another one follows. */
  readonly pages: number;
}

export interface RelationModel {
  readonly nodes: readonly RelationNode[];
  readonly edges: readonly RelationEdge[];
  readonly missing: RelationMissing;
}

/** The parameters as the section declares them, with the defaults a template leaves out. */
interface Paths {
  readonly nodesPath: string;
  readonly nodePath: string;
  readonly fieldsPath: string;
  readonly fieldPath: string;
  readonly fieldMarksPath: string;
  readonly edgesPath: string;
  readonly nodeEdgesPath: string;
  readonly fieldEdgesPath: string;
  readonly edgeFromPath: string;
  readonly edgeToPath: string;
  readonly edgeLabelPath: string;
  readonly edgeIdPath: string;
  readonly morePath: string;
}

const text = (params: Readonly<Record<string, unknown>>, name: string, fallback: string): string =>
  typeof params[name] === 'string' ? String(params[name]) : fallback;

export function pathsOf(params: Readonly<Record<string, unknown>>): Paths {
  return {
    nodesPath: text(params, 'nodesPath', '.'),
    nodePath: text(params, 'nodePath', ''),
    fieldsPath: text(params, 'fieldsPath', ''),
    fieldPath: text(params, 'fieldPath', ''),
    fieldMarksPath: text(params, 'fieldMarksPath', ''),
    edgesPath: text(params, 'edgesPath', ''),
    nodeEdgesPath: text(params, 'nodeEdgesPath', ''),
    fieldEdgesPath: text(params, 'fieldEdgesPath', ''),
    edgeFromPath: text(params, 'edgeFromPath', 'from'),
    edgeToPath: text(params, 'edgeToPath', 'to'),
    edgeLabelPath: text(params, 'edgeLabelPath', 'label'),
    edgeIdPath: text(params, 'edgeIdPath', 'edgeId'),
    morePath: text(params, 'morePath', 'pageInfo'),
  };
}

/** The rows a path names: an absent path, or a value that is no list, holds no rows. */
function rowsAt(value: unknown, path: string): readonly unknown[] {
  if (path === '') return [];
  const held = valueAt(value, path);
  return Array.isArray(held) ? held : [];
}

/** The identity a row names, or nothing when the row names no entity: no anonymous box is drawn. */
function identityAt(row: unknown, path: string): { id: string; kind: string; label: string } | undefined {
  const held = path === '' ? row : valueAt(row, path);
  if (held === null || typeof held !== 'object') return undefined;
  const record = held as Record<string, unknown>;
  const id = record['id'];
  if (typeof id !== 'string' || id === '') return undefined;
  const kind = record['kind'];
  const label = record['label'];
  return {
    id,
    kind: typeof kind === 'string' ? kind : '',
    label: typeof label === 'string' && label !== '' ? label : id,
  };
}

/** The words one row is marked with: a list of texts, or the one text the row names. */
function marksAt(row: unknown, path: string): readonly string[] {
  if (path === '') return [];
  const held = valueAt(row, path);
  if (typeof held === 'string') return held === '' ? [] : [held];
  if (!Array.isArray(held)) return [];
  return held.filter((one): one is string => typeof one === 'string' && one !== '');
}

/** A link's own words, when the row carries any. */
function textAt(row: unknown, path: string): string | undefined {
  if (path === '') return undefined;
  const held = valueAt(row, path);
  return typeof held === 'string' && held !== '' ? held : undefined;
}

/** One link as a row states it; the source is the row it hangs under when the row names none. */
interface EdgeRow {
  readonly row: unknown;
  /** The row's own end — the node or the child row the links were listed under. */
  readonly implied?: string;
}

/** The end an id names: a box, a row inside one, or nothing when the answer holds neither. */
function endOf(id: string, boxes: ReadonlySet<string>, owner: ReadonlyMap<string, string>, fieldsOnly: boolean): RelationEnd | undefined {
  if (!fieldsOnly && boxes.has(id)) return { node: id };
  const held = owner.get(id);
  return held === undefined ? undefined : { node: held, field: id };
}

/**
 * Whether the connection a list answers says another page follows it: the caller's own `first` cut rows away, and a
 * picture that showed the first page as the whole one would be a smaller answer than the graph holds.
 */
function moreOf(owner: unknown, path: string, morePath: string): boolean {
  if (morePath === '') return false;
  const cut = path.lastIndexOf('.');
  const parent = cut < 0 ? '' : path.slice(0, cut);
  const held = valueAt(owner, parent === '' ? morePath : `${parent}.${morePath}`);
  return held !== null && typeof held === 'object' && (held as Record<string, unknown>)['hasNextPage'] === true;
}

/**
 * The picture one section's data holds, under the paths its template declares. Every list is read once and joined by a
 * map, so the walk is linear in the number of nodes, rows and links whatever the graph answers.
 */
export function relationsOf(data: unknown, params: Readonly<Record<string, unknown>>, language = 'en'): RelationModel {
  if (params['projection'] === true) return projectedRelations(data, params, language);
  return nestedRelations(data, params);
}

function nestedRelations(data: unknown, params: Readonly<Record<string, unknown>>, fieldsOnly = false): RelationModel {
  const paths = pathsOf(params);
  const nodes: RelationNode[] = [];
  const nodeRows: { row: unknown; node: RelationNode; fields: { row: unknown; field: RelationField }[] }[] = [];
  const boxes = new Set<string>();
  const owner = new Map<string, string>();
  // A row's own id names the row inside its box: two entities never share an id in one answer, so the identity of every
  // row is held once and a row is never searched for among the rows already drawn.
  const rowIds = new Set<string>();
  let missingRows = 0;
  let pages = moreOf(data, paths.nodesPath, paths.morePath) ? 1 : 0;
  for (const row of rowsAt(data, paths.nodesPath)) {
    const node = identityAt(row, paths.nodePath);
    if (node === undefined) { missingRows += 1; continue; }
    if (boxes.has(node.id)) continue;
    const fields: RelationField[] = [];
    const fieldRows: { row: unknown; field: RelationField }[] = [];
    if (moreOf(row, paths.fieldsPath, paths.morePath)) pages += 1;
    for (const fieldRow of rowsAt(row, paths.fieldsPath)) {
      const field = identityAt(fieldRow, paths.fieldPath);
      if (field === undefined) { missingRows += 1; continue; }
      if (rowIds.has(field.id)) continue;
      rowIds.add(field.id);
      const held = { ...field, marks: marksAt(fieldRow, paths.fieldMarksPath) };
      fields.push(held);
      fieldRows.push({ row: fieldRow, field: held });
    }
    const drawn: RelationNode = { ...node, fields };
    nodes.push(drawn);
    boxes.add(node.id);
    // A row's own id names the row inside its box: two entities never share an id in one answer.
    for (const field of fields) owner.set(field.id, node.id);
    nodeRows.push({ row, node: drawn, fields: fieldRows });
  }
  if (moreOf(data, paths.edgesPath, paths.morePath)) pages += 1;
  const listed: EdgeRow[] = rowsAt(data, paths.edgesPath).map((row) => ({ row }));
  for (const node of nodeRows) {
    if (moreOf(node.row, paths.nodeEdgesPath, paths.morePath)) pages += 1;
    for (const row of rowsAt(node.row, paths.nodeEdgesPath)) listed.push({ row, implied: node.node.id });
    for (const field of node.fields) {
      if (moreOf(field.row, paths.fieldEdgesPath, paths.morePath)) pages += 1;
      for (const row of rowsAt(field.row, paths.fieldEdgesPath)) listed.push({ row, implied: field.field.id });
    }
  }
  const edges: RelationEdge[] = [];
  const seen = new Set<string>();
  let missingEdges = 0;
  for (const entry of listed) {
    const fromId = textAt(entry.row, paths.edgeFromPath) ?? entry.implied;
    const toId = textAt(entry.row, paths.edgeToPath);
    if (fromId === undefined || toId === undefined) { missingEdges += 1; continue; }
    const from = endOf(fromId, boxes, owner, fieldsOnly);
    const to = endOf(toId, boxes, owner, fieldsOnly);
    if (from === undefined || to === undefined) { missingEdges += 1; continue; }
    const label = textAt(entry.row, paths.edgeLabelPath);
    const id = textAt(entry.row, paths.edgeIdPath);
    const group = textAt(entry.row, text(params, 'edgeGroupPath', ''));
    const position = valueAt(entry.row, text(params, 'edgePositionPath', ''));
    const evidence = fieldsOnly ? valueAt(entry.row, 'linkEvidence') : undefined;
    // An answer that names its edge is deduplicated by that name alone: two constraints between the same two rows keep
    // their own arrows, and the same edge listed under both of its ends is one arrow. An answer naming none falls back
    // to what it shows — the ends and the words.
    const key = id === undefined ? JSON.stringify([from.node, from.field ?? '', to.node, to.field ?? '', label ?? '']) : `id\u0000${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({
      from, to, ...(label === undefined ? {} : { label }), ...(id === undefined ? {} : { id }),
      ...(group === undefined ? {} : { group }), ...(typeof position === 'number' ? { position } : {}),
      ...(evidence == null ? {} : { evidence }),
    });
  }
  return { nodes, edges, missing: { rows: missingRows, edges: missingEdges, pages } };
}

interface MarkRule { readonly path: string; readonly value: boolean; readonly label: LocalizedText }

/** Assemble the flat read by identity, then use the same box and port model as nested sections. */
function projectedRelations(data: unknown, params: Readonly<Record<string, unknown>>, language: string): RelationModel {
  const boxes = new Map<string, { entity: ReturnType<typeof identityAt>; fields: { entity: unknown; marks: string[] }[] }>();
  const fields: { owner: string; entity: unknown; id: string }[] = [];
  const links: unknown[] = [];
  const outgoing = new Set<string>();
  let missing = 0;
  for (const answer of rowsAt(data, 'edges')) {
    const row = valueAt(answer, 'node');
    const type = textAt(row, 'rowType');
    if (type === 'LINK') {
      links.push(row);
      const from = textAt(row, 'fromId');
      if (from !== undefined) outgoing.add(from);
      continue;
    }
    const entity = identityAt(row, 'entity');
    const owner = textAt(row, 'ownerId');
    if (entity === undefined || (type !== 'BOX' && (type !== 'FIELD' || owner === undefined))) { missing += 1; continue; }
    if (type === 'BOX') boxes.set(entity.id, { entity, fields: [] });
    else fields.push({ owner: owner!, entity: valueAt(row, 'entity'), id: entity.id });
  }
  const rules = Array.isArray(params['fieldMarks']) ? params['fieldMarks'] as MarkRule[] : [];
  const outgoingMark = titleIn(params['outgoingMark'] as LocalizedText | undefined, language);
  for (const field of fields) {
    const box = boxes.get(field.owner);
    if (box === undefined) { missing += 1; continue; }
    const marks = [...marksAt(field.entity, text(params, 'fieldMarksPath', ''))];
    for (const rule of rules) {
      const label = titleIn(rule.label, language);
      if (label !== undefined && valueAt(field.entity, rule.path) === rule.value) marks.push(label);
    }
    if (outgoingMark !== undefined && outgoing.has(field.id)) marks.push(outgoingMark);
    box.fields.push({ entity: field.entity, marks: [...new Set(marks)] });
  }
  const picture = nestedRelations({ boxes: [...boxes.values()], links }, {
    nodesPath: 'boxes', nodePath: 'entity', fieldsPath: 'fields', fieldPath: 'entity', fieldMarksPath: 'marks',
    edgesPath: 'links', edgeFromPath: 'fromId', edgeToPath: 'toId', edgeIdPath: 'edgeId',
    edgeLabelPath: text(params, 'edgeLabelPath', 'label'),
    edgeGroupPath: text(params, 'edgeGroupPath', ''), edgePositionPath: text(params, 'edgePositionPath', ''),
  }, true);
  return { ...picture, missing: { ...picture.missing, rows: picture.missing.rows + missing } };
}
