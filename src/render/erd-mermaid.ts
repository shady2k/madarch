/**
 * The same ERD projection as Mermaid's own `erDiagram` source (ALX-2962): every table the projection names is an entity
 * box, every column its attribute with its declared type and keys, and every foreign key the relation between the two
 * tables. The server writes the text and Mermaid's renderer draws it in the reader's browser, as the flowchart tab
 * already does; nothing here lays a picture out.
 *
 * The entity tokens are the projection's own stable ids, and each carries its table's name as its label: Mermaid keeps
 * two tables of the same name apart, and a press on a box finds its page by the id the source put there.
 */

export interface ErdMermaidAttribute {
  readonly name: string;
  readonly type?: string;
  readonly key?: readonly string[];
}

export interface ErdMermaidEntity {
  readonly id: string;
  readonly label: string;
  readonly attributes: readonly ErdMermaidAttribute[];
}

export interface ErdMermaidRelationship {
  readonly from: string;
  readonly to: string;
  readonly fromCardinality?: 'one' | 'many';
  readonly toCardinality?: 'one' | 'many';
  readonly fromOptional?: boolean;
  readonly toOptional?: boolean;
  readonly label?: string;
}

export interface ErdMermaidDocument {
  readonly entities: readonly ErdMermaidEntity[];
  readonly relationships: readonly ErdMermaidRelationship[];
}

/**
 * Text Mermaid reads inside a quoted label: a quote ends the label, `%` and `\` end the token it stands in (the grammar's
 * `ENTITY_NAME` holds none of them), and a control character breaks the line, so each is written as what a reader can still
 * recognise. A table is named whatever its schema names it.
 */
function labelText(text: string): string {
  let held = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    held += char === '"' ? "'"
      : char === '\\' ? '/'
        : char === '%' ? '％'
          : code < 0x20 || code === 0x7f ? ' ' : char;
  }
  return held;
}

/**
 * One attribute or entity word of Mermaid's ER grammar: letters (any script), digits, and the punctuation the grammar
 * keeps (`_ ( ) [ ] , . -`). A declared type carries SQL's own spaces (`bigint NOT NULL`), which the word cannot hold, so
 * each becomes the separator the word may carry; the row still says the same type. The grammar reads a word's first
 * character from a narrower set (a letter, `_` or `*`), and reads a word that spells a key (`PK`, `FK`, `UK`) as the key
 * rather than a name, so such a word stands one underscore further in and the row's comment keeps the name itself.
 */
function word(text: string): string {
  let held = '';
  for (const char of text) {
    held += wordChar(char) ? char : '_';
  }
  if (held === '') return '_';
  if (!leadingChar(held[0] ?? '') || isKeyWord(held)) held = `_${held}`;
  return held;
}

/** The characters Mermaid's ER grammar reads as the first of a word: `[\*A-Za-z_\u00C0-\uFFFF]`. */
function leadingChar(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  if (char === '*' || char === '_') return true;
  if (code >= 0x80) return char.trim() !== '';
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

/** Whether a word is one Mermaid's ER grammar reads as a key of a row (`PK`, `FK`, `UK`, case-insensitively). */
function isKeyWord(word: string): boolean {
  const held = word.toLowerCase();
  return held === 'pk' || held === 'fk' || held === 'uk';
}

/**
 * Whether Mermaid's ER grammar reads a character as part of a word: a digit, a Latin letter, the ASCII punctuation the
 * grammar keeps, or any non-ASCII text that is not a space (a table or column keeps its own script).
 */
function wordChar(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  if (code >= 0x80) return char.trim() !== '';
  if (code >= 0x30 && code <= 0x39) return true;
  if (code >= 0x41 && code <= 0x5a) return true;
  if (code >= 0x61 && code <= 0x7a) return true;
  return '_()[],.-'.includes(char);
}

/** The two ends of one relation, as Mermaid writes them from left to right (`||--o{`). */
function ends(relationship: ErdMermaidRelationship): string {
  const fromMany = relationship.fromCardinality === 'many';
  const toMany = relationship.toCardinality === 'many';
  // An unknown lower bound draws the end that may be absent: the relation's own label already says the minimum is
  // unknown, and a mandatory end would state what the projection does not know.
  const fromOptional = relationship.fromOptional !== false;
  const toOptional = relationship.toOptional !== false;
  const left = fromMany ? (fromOptional ? '}o' : '}|') : (fromOptional ? '|o' : '||');
  const right = toMany ? (toOptional ? 'o{' : '|{') : (toOptional ? 'o|' : '||');
  return `${left}--${right}`;
}

function keysOf(attribute: ErdMermaidAttribute): string {
  const names: string[] = [];
  for (const key of attribute.key ?? []) {
    const held = key.toUpperCase();
    if ((held === 'PK' || held === 'FK' || held === 'UK') && !names.includes(held)) names.push(held);
  }
  return names.join(',');
}

/** The first word of a declared type: `bigint` of `bigint NOT NULL`, the whole of `numeric(10,2)`. */
function head(text: string): string {
  let held = '';
  for (const char of text.trim()) {
    if (char.trim() === '') break;
    held += char;
  }
  return held;
}

function attributeRow(attribute: ErdMermaidAttribute): string {
  const declared = attribute.type ?? 'unknown';
  // Mermaid's word holds no space, so the row names the type's own first word; the comment keeps the declaration as the
  // graph holds it (`bigint NOT NULL`) and a name whose characters had to stand in for others.
  const type = word(head(declared));
  const name = word(attribute.name);
  const keys = keysOf(attribute);
  const exact = [attribute.name === name ? undefined : attribute.name, declared === type ? undefined : declared]
    .filter((part): part is string => part !== undefined);
  const comment = exact.length === 0 ? '' : ` "${labelText(exact.join(' · '))}"`;
  return `    ${type} ${name}${keys === '' ? '' : ` ${keys}`}${comment}`;
}

/**
 * The ERD projection as Mermaid's `erDiagram` source: one block per table, one row per column, and one relation per
 * foreign key, in the projection's own order. An empty document is the bare header the caller answers as an empty
 * picture.
 */
export function erdMermaid(document: ErdMermaidDocument): string {
  const lines: string[] = ['erDiagram'];
  for (const entity of document.entities) {
    // A box's label is never empty: the grammar's quoted name holds at least one character, so a table whose label says
    // nothing is known by its own token.
    const label = labelText(entity.label);
    lines.push(`  ${word(entity.id)} [ "${label === '' ? word(entity.id) : label}" ] {`);
    for (const attribute of entity.attributes) lines.push(attributeRow(attribute));
    lines.push('  }');
  }
  // A relation always carries its label's colon and quotes: a foreign key without a name is still a relation, and the
  // grammar offers no label-less form of one (ALX-2962, review finding 1).
  for (const relationship of document.relationships) {
    lines.push(`  ${word(relationship.from)} ${ends(relationship)} ${word(relationship.to)} : "${labelText(relationship.label ?? '')}"`);
  }
  return `${lines.join('\n')}\n`;
}
