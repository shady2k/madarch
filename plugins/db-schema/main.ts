import { createHash } from 'node:crypto';
/// <reference path="./ambient.d.ts" />
/**
 * The `db-schema` plugin (decision 0035, items 3 and 8; task madarch-47vw.3): it reads the SQL the code holds and answers
 * the catalogue's data entities — the database, its tables, their columns, indexes and triggers, and the edges that say which table
 * holds which column or index, which column references which, and which file declares the table.
 *
 * The files are the graph's TypeScript file vertices and their content, which the host answers: the plugin reads no
 * repository and walks no folder (items 9 and 15). A JavaScript/TypeScript parser (`@babel/parser`) gives every string and
 * template literal with its place; a PostgreSQL parser (`libpg-query`, libpg_query compiled to WebAssembly) reads each
 * literal that is SQL. No regular expression decides what SQL is, and no list of names stands in for the parse.
 *
 * A template literal with substitutions is read with each substitution standing as one harmless placeholder. A literal
 * the PostgreSQL parser refuses leaves the unit partial. Statements with runtime object keys fall outside the static
 * inventory. Substitutions that obscure facts about a static object leave the unit partial.
 *
 * A selected file whose text the read did not reach is stated the same way, never dropped: the graph read returning no
 * blob for it, the host refusing the read in its own words, and a binary answer are told apart in the unit's `problems`,
 * so an empty catalogue always says which boundary answered nothing (ALX-2915, ALX-2890). Only CREATE TABLE, CREATE INDEX, CREATE UNIQUE INDEX
 * ALTER TABLE and CREATE TRIGGER state the structure. CREATE FUNCTION tells whether a trigger's function body is readable.
 *
 * A foreign key is read as the constraint the SQL states, not as a handful of column pairs: its pairs keep the order the
 * constraint gives them, and a reference that names no column is proven by the referenced table's own stated primary key
 * or reported partial — the first column is never put where the SQL named none. Two foreign keys between the same
 * columns, and a composite key's pairs, stay apart by the constraint's identity and the pair's position. A CHECK or a
 * composite UNIQUE the SQL writes as a table constraint belongs to the table, never to one of its columns.
 *
 * The line of each fact comes from the byte offsets the PostgreSQL parser states, counted in the parser's own UTF-8 text;
 * every fact's evidence is the statement that states it (its CREATE, its CREATE INDEX, the ALTER that adds it), and the
 * answer's evidence names the immutable snapshot of that exact source, never another version of the file.
 */
import { parse as parseTypeScript } from '@babel/parser';
import { loadModule as loadPostgres, parseSync as parsePostgres, scanSync as scanPostgres, type ScanToken } from 'libpg-query';
import { codePointOrder, definePlugin, graphFileBlobs, PLUGIN_MESSAGE_BYTES, type EdgeResult, type ExtractContext, type Unit, type UnitResult, type VertexResult } from 'madarch-plugin-sdk';

/** The kinds the plugin fills. */
const DATABASE_KIND = 'code.database';
const TABLE_KIND = 'code.table';
const COLUMN_KIND = 'code.column';
const INDEX_KIND = 'code.index';
const TRIGGER_KIND = 'code.trigger';

/** The edge kinds the plugin states. */
const HAS_COLUMN = 'code.has-column';
const HAS_INDEX = 'code.has-index';
const FOREIGN_KEY = 'code.foreign-key';
const DECLARED_IN = 'code.declared-in';

/** What a database this reader fills can state about its migrations: a source that lists them was never read. */
const NOT_DESCRIBED = 'not-described';

/** The placeholder each substitution of a template literal stands as, where the PostgreSQL parser needs a token. */
const PLACEHOLDER = 'madarch_substitution';

/** Where a value was read: the repository, the file and the lines the literal stands on. */
interface Place {
  readonly repository: string;
  readonly path: string;
  readonly digest: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  /** The commit the repository was pinned at when the file was read, when the host stated one: the reader's shares. */
  readonly commit?: string;
}

/** A literal the plugin could not read whole, with the place that says where: never a silence. */
interface Problem {
  readonly repository: string;
  readonly path: string;
  readonly line: number;
  readonly message: string;
  readonly onlyKind?: typeof TRIGGER_KIND;
  /**
   * The place is a file the read did not reach, not a fault in a text the read took: one file is one such place, however
   * many patterns selected it, while a fault keeps its own line, its own words and its own place.
   */
  readonly unread?: boolean;
}

/** One column as the SQL states it. */
interface Column {
  readonly name: string;
  type: string;
  nullable: boolean;
  defaultText: string | null;
  primary_key: boolean;
  unique: boolean;
  readonly checks: string[];
  readonly place: Place;
  declaration?: Place;
}

/**
 * One pair of a foreign key's columns, in the order the constraint states the pair. The target is null when the SQL
 * names no column, and only the referenced table's own stated primary key proves it later.
 */
interface ForeignKeyPair {
  readonly source: string;
  readonly target: string | null;
}

/**
 * One foreign key constraint: the columns it joins, the name the SQL gives it, and the statement that states it. The
 * identity tells repeats between the same columns apart, so two foreign keys between one column pair stay two edges,
 * and the pairs of one composite key share it and are read back by their position.
 */
interface ForeignKey {
  readonly name: string | null;
  readonly targetTable: string;
  readonly pairs: readonly ForeignKeyPair[];
  readonly place: Place;
  readonly line: number;
}

/** One index the SQL creates. */
interface Index {
  readonly name: string;
  readonly unique: boolean;
  readonly method: string;
  readonly keys: readonly ({ readonly column: string } | { readonly expression: string })[];
  readonly where: string | null;
  readonly place: Place;
}

interface Trigger {
  readonly name: string;
  readonly table: string;
  readonly timing: string;
  readonly events: readonly string[];
  readonly functionName: readonly string[];
  readonly place: Place;
}

type BodyAvailability = 'definition-not-found' | 'body-not-in-source' | 'body-composed-at-runtime' | 'ambiguous-definition' | null;

/**
 * What one SQL literal established of a trigger function's body: why it is unavailable, when it is, and the static body
 * itself. The body is kept so that two declarations of different bodies are told apart from one body written twice
 * (ALX-3074).
 */
interface TriggerBody {
  readonly availability: BodyAvailability;
  readonly body?: string;
}

/**
 * The declarations of one trigger function and the one body the read publishes. Each literal is a SQL script whose
 * statements run in order, so only a `CREATE OR REPLACE` inside a literal proves that one declaration replaces another.
 * Text written lower in a file proves nothing about which branch of the file runs, and neither does a second literal:
 * what a file does not prove stands beside the first declaration instead of erasing it (ALX-3098).
 */
interface TriggerBodies {
  /** Each literal's own answer, keyed by file path and then by the literal's position in that file. */
  readonly literals: Map<string, Map<number, TriggerBody>>;
  /** What the read publishes: the one body every literal agrees on, or the reason no one body stands. */
  published: TriggerBody;
}

/**
 * What one declaration states of a table: its columns as their signatures, its primary key, its table constraints and its
 * foreign keys. A repeated declaration is compared with the shape the first one stated, never with the table as later
 * statements left it (ALX-3034).
 */
interface DeclaredShape {
  readonly columns: ReadonlyMap<string, string>;
  readonly primaryKey: readonly string[];
  readonly primaryKeyAmbiguous: boolean;
  readonly constraints: readonly string[];
  readonly foreignKeys: readonly string[];
}

/** One table as the SQL creates and alters it, with the place that declares it. */
interface Table {
  readonly database: string;
  readonly name: string;
  readonly schema: string | null;
  readonly columns: Map<string, Column>;
  readonly indexes: Map<string, Index>;
  readonly foreignKeys: ForeignKey[];
  /** The table-level constraints the SQL states: composite UNIQUE keys and CHECK expressions, in declaration order. */
  readonly constraints: string[];
  /** The columns of the table's primary key, in the order the SQL states them; a reference may name them by omission. */
  readonly primaryKey: string[];
  primaryKeyAmbiguous?: boolean;
  readonly notes: string[];
  /**
   * Every place the SQL declares this table, in the order it states them. An identical `CREATE TABLE IF NOT EXISTS`
   * states the same table a second time, so the table keeps both places instead of one being dropped or warned about
   * (ALX-3016): the vertex rests on the first, and every place is a `code.declared-in` edge of its own.
   */
  readonly declarations: Place[];
  declaration?: Place;
  /**
   * The shape the first declaration itself stated, captured before any later ALTER TABLE touches the table: a repeat is
   * compared with this state, so a column another statement added is no conflict of the repeat (ALX-3034).
   */
  stated?: DeclaredShape;
  readonly place: Place;
  /** Whether the first declaration the SQL states is `IF NOT EXISTS`, the form a repeated declaration may fold into. */
  ifNotExists: boolean;
}

/**
 * One database: the repository whose code holds the SQL, and the tables. It also keeps what the read learned of the
 * dialect (PostgreSQL-only syntax, types and functions, and the driver the code imports) and the session-local tables
 * the SQL creates, which are no tables of the product's schema.
 */
interface Database {
  readonly name: string;
  readonly repository: string;
  readonly tables: Map<string, Table>;
  readonly triggers: Map<string, Trigger>;
  readonly triggerBodies: Map<string, TriggerBodies>;
  readonly place: Place;
  /** Why this database reads as PostgreSQL: the dialect's own markers, never a guess from a generic statement. */
  readonly dialect: Set<string>;
  /** The names of the session-local (`TEMP`) tables the SQL creates: they never reach the published schema. */
  readonly sessionTables: Set<string>;
}

/** Everything the unit read, by repository and database name. */
interface Model {
  readonly databases: Map<string, Database>;
  readonly problems: Problem[];
}

// ---- PostgreSQL's AST, as this plugin reads it ------------------------------------------------

/** A node of libpg_query's answer: the protobuf JSON shape, read field by field. */
type PgNode = { readonly [field: string]: unknown };

/** The node wrapped under one key of a libpg_query element, such as `{"ColumnDef": {...}}`. */
function only(element: unknown, key: string): PgNode | undefined {
  if (element === null || typeof element !== 'object') return undefined;
  const held = (element as Record<string, unknown>)[key];
  return held !== null && typeof held === 'object' && !Array.isArray(held) ? (held as PgNode) : undefined;
}

/** One string value libpg_query writes as `{"String": {"sval": "x"}}`, or undefined. */
function stringOf(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const held = (value as Record<string, unknown>)['String'];
  if (held === null || typeof held !== 'object') return undefined;
  const sval = (held as Record<string, unknown>)['sval'];
  return typeof sval === 'string' ? sval : undefined;
}

/** The strings of a libpg_query string list, in their order, skipping any that is not one. */
function stringsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((one) => { const text = stringOf(one); return text === undefined ? [] : [text]; });
}

/** The integer libpg_query writes in a protobuf JSON field; a field it leaves out is protobuf's zero. */
function integerOf(value: unknown): number {
  if (value === null || typeof value !== 'object') return 0;
  const held = value as Record<string, unknown>;
  const ival = held['ival'];
  return typeof ival === 'number' ? ival : 0;
}

/** The PostgreSQL type name of one `TypeName` node, as the SQL writes it: `bigint`, `text`, `numeric(10, 2)`. */
function typeTextOf(typeName: PgNode | undefined): string {
  if (typeName === undefined) return 'unknown';
  const names = stringsOf(typeName['names']);
  const bare = names.filter((one) => one !== 'pg_catalog');
  const last = bare[bare.length - 1] ?? 'unknown';
  const rendered = PG_TYPE_NAMES[last] ?? last;
  const bounds = Array.isArray(typeName['arrayBounds']) ? typeName['arrayBounds'].length : 0;
  const args = Array.isArray(typeName['typmods']) ? (typeName['typmods'] as unknown[]).flatMap((one) => {
    const constant = only(one, 'A_Const');
    const value = constant === undefined ? undefined : constantTextOf(constant);
    return value === undefined ? [] : [value];
  }) : [];
  return `${rendered}${args.length === 0 ? '' : `(${args.join(', ')})`}${'[]'.repeat(bounds)}`;
}

/** PostgreSQL's internal type names as the SQL writes them. */
const PG_TYPE_NAMES: Readonly<Record<string, string>> = {
  bool: 'boolean',
  bpchar: 'character',
  float4: 'real',
  float8: 'double precision',
  int2: 'smallint',
  int4: 'integer',
  int8: 'bigint',
  serial: 'serial',
  serial4: 'serial',
  serial8: 'bigserial',
  time: 'time without time zone',
  timestamp: 'timestamp without time zone',
  timestamptz: 'timestamp with time zone',
  timetz: 'time with time zone',
  varchar: 'character varying',
};

/** One `A_Const` as the SQL writes it. A field protobuf omits is its zero, so an empty `ival` stands for 0. */
function constantTextOf(constant: PgNode): string | undefined {
  if (constant['isnull'] !== undefined) return 'null';
  const sval = only(constant, 'sval');
  if (sval !== undefined) {
    const text = stringOf({ String: sval }) ?? '';
    return `'${text.replaceAll("'", "''")}'`;
  }
  if (constant['ival'] !== undefined) return String(integerOf(constant['ival']));
  const fval = constant['fval'];
  if (typeof fval === 'string') return fval;
  if (constant['boolval'] !== undefined) {
    const held = constant['boolval'];
    const value = held !== null && typeof held === 'object' ? (held as Record<string, unknown>)['boolval'] : undefined;
    return value === true ? 'true' : 'false';
  }
  return undefined;
}

/**
 * One expression of the SQL as text: the values and calls the code holds (`gen_random_uuid()`, `'{}'::jsonb`,
 * `a > 0`), and, for a node this reader does not render, the node's own JSON — complete, never a guess at less.
 */
function expressionTextOf(expression: unknown): string | undefined {
  if (expression === null || typeof expression !== 'object') return undefined;
  const held = expression as Record<string, unknown>;
  const constant = only(held, 'A_Const');
  if (constant !== undefined) return constantTextOf(constant);
  const func = only(held, 'FuncCall');
  if (func !== undefined) {
    const name = stringsOf(func['funcname']).join('.');
    const args = Array.isArray(func['args']) ? (func['args'] as unknown[]).flatMap((one) => { const text = expressionTextOf(one); return text === undefined ? [] : [text]; }) : [];
    return `${name}(${args.join(', ')})`;
  }
  const cast = only(held, 'TypeCast');
  if (cast !== undefined) {
    const arg = expressionTextOf(cast['arg']);
    const type = typeTextOf(only(cast, 'typeName'));
    return arg === undefined ? undefined : `${arg}::${type}`;
  }
  const column = only(held, 'ColumnRef');
  if (column !== undefined) {
    const fields = stringsOf(column['fields']);
    if (fields.length > 0) return fields.join('.');
  }
  const array = only(held, 'A_ArrayExpr');
  if (array !== undefined) {
    const items = Array.isArray(array['elements']) ? (array['elements'] as unknown[]).flatMap((one) => { const text = expressionTextOf(one); return text === undefined ? [] : [text]; }) : [];
    return `ARRAY[${items.join(', ')}]`;
  }
  const operator = only(held, 'A_Expr');
  if (operator !== undefined) {
    const kind = String(operator['kind'] ?? '');
    const name = stringsOf(operator['name']).join(' ');
    const left = expressionTextOf(operator['lexpr']);
    const right = expressionTextOf(operator['rexpr']);
    if (kind === 'AEXPR_OP' && left !== undefined && right !== undefined) return `${left} ${name} ${right}`;
    if (kind === 'AEXPR_OP' && right !== undefined) return `${name} ${right}`;
  }
  const nullTest = only(held, 'NullTest');
  if (nullTest !== undefined) {
    const arg = expressionTextOf(nullTest['arg']);
    const kind = String(nullTest['nulltesttype'] ?? '');
    if (arg !== undefined && kind === 'IS_NOT_NULL') return `${arg} IS NOT NULL`;
    if (arg !== undefined && kind === 'IS_NULL') return `${arg} IS NULL`;
  }
  const list = only(held, 'List');
  if (list !== undefined) {
    const items = Array.isArray(list['items']) ? (list['items'] as unknown[]).flatMap((one) => { const text = expressionTextOf(one); return text === undefined ? [] : [text]; }) : [];
    return items.join(', ');
  }
  return JSON.stringify(expression);
}

// ---- reading the literals --------------------------------------------------------------------

/**
 * What the SQL lexer says about one literal: whether any word of it is a keyword that opens a statement this plugin
 * reads, and whether the literal opens with such a statement. The words are the lexer's tokens, so whether a literal is
 * SQL is never a pattern over the source text.
 */
type SchemaOpening = 'schema' | 'trigger' | false;

const SCAN_CACHE = new Map<string, { holds: boolean; opens: SchemaOpening }>();

function schemaTokensOf(text: string): { holds: boolean; opens: SchemaOpening; tokens?: readonly ScanToken[] } {
  const cached = SCAN_CACHE.get(text);
  if (cached !== undefined && !cached.holds) return cached;
  let scanned: ReturnType<typeof scanPostgres>;
  try {
    scanned = scanPostgres(text) as typeof scanned;
  } catch {
    // The lexer can reject a literal before returning its leading tokens, for example for an unterminated SQL string.
    // Recover the opening words so an obvious schema declaration still reaches the parser and records its refusal.
    const openingWords = text.match(/^\s*(?:(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*((?:[A-Za-z]+\b\s*){1,8})/u)?.[1];
    const opens = opensSchemaStatement(openingWords?.trim().toUpperCase().split(/\s+/u) ?? []);
    if (opens !== false) return { holds: true, opens, tokens: [] };
    SCAN_CACHE.set(text, { holds: false, opens: false });
    return { holds: false, opens: false };
  }
  const words: string[] = [];
  const tokens = (scanned.tokens ?? []).filter(token => token.tokenName !== 'SQL_COMMENT' && token.tokenName !== 'C_COMMENT');
  for (const token of tokens) {
    if (token.keywordKind > 0) words.push(token.text.toUpperCase());
  }
  const answer = { holds: words.includes('CREATE') || words.includes('ALTER'), opens: opensSchemaStatement(words) };
  SCAN_CACHE.set(text, answer);
  return answer.holds ? { ...answer, tokens } : answer;
}

/**
 * Whether the first words of a literal open `CREATE [UNIQUE] TABLE|INDEX` or `ALTER TABLE`, reading the words the SQL
 * lexer gave: the modifiers PostgreSQL admits between CREATE and the object are skipped, and a literal that only
 * mentions a keyword inside a sentence opens no statement.
 */
function opensSchemaStatement(words: readonly string[]): SchemaOpening {
  if (words[0] === 'ALTER') return words[1] === 'TABLE' ? 'schema' : false;
  if (words[0] !== 'CREATE') return false;
  let at = 1;
  while (CREATE_MODIFIERS.includes(words[at] ?? '')) at += 1;
  if (words[at] === 'TRIGGER') return 'trigger';
  return words[at] === 'TABLE' || words[at] === 'INDEX' ? 'schema' : false;
}

/** The words PostgreSQL admits between CREATE and the table or index it creates. */
const CREATE_MODIFIERS: readonly string[] = ['OR', 'REPLACE', 'TEMP', 'TEMPORARY', 'UNLOGGED', 'UNIQUE', 'GLOBAL', 'LOCAL', 'CONSTRAINT'];

/** One string or template literal the TypeScript parser found, with its place in the file. */
interface Literal {
  /** The literal's text, with one placeholder standing where a substitution was. */
  readonly text: string;
  /** The line of the file the literal opens on. */
  readonly line: number;
  /** Lines at offsets in the parser input, before converting its UTF-8 byte offsets. */
  readonly sourceLines: readonly SourceLine[];
  /** Offsets where an unresolved TypeScript substitution inserted a placeholder into the parser input. */
  readonly substitutions: readonly number[];
  readonly placeholder?: string;
}

interface SourceLine { readonly offset: number; readonly line: number }

/** The cooked value already holds the decoded escapes. Count their widths only to locate physical line continuations. */
function stringSourceLines(raw: string, firstLine: number): SourceLine[] {
  const lines = [{ offset: 0, line: firstLine }];
  if (!raw.includes('\n')) return lines;
  const escapes = /\\(?:\r\n|u\{[\da-fA-F]+\}|u[\da-fA-F]{4}|x[\da-fA-F]{2}|[0-3][0-7]{1,2}|[4-7][0-7]|[\s\S])/g;
  let consumed = 0;
  let cooked = 0;
  let line = firstLine;
  for (const match of raw.matchAll(escapes)) {
    const escape = match[0];
    cooked += match.index - consumed;
    consumed = match.index + escape.length;
    if (escape.endsWith('\n')) lines.push({ offset: cooked, line: ++line });
    else if (escape !== '\\\r') cooked += escape.startsWith('\\u{') && Number.parseInt(escape.slice(3, -1), 16) > 0xffff ? 2 : 1;
  }
  return lines;
}

/** The offsets one text's lines start at, so a position's line is a search rather than a walk from the file's start. */
function lineStartsOf(text: string): number[] {
  const starts: number[] = [0];
  for (let at = 0; at < text.length; at += 1) if (text[at] === '\n') starts.push(at + 1);
  return starts;
}

/** The line a byte offset of a text stands on, counted from 1. */
function lineAt(starts: readonly number[], offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (starts[middle]! <= offset) low = middle;
    else high = middle - 1;
  }
  return low + 1;
}

/** What one TypeScript file holds for this reader: its SQL literals, and the modules it imports. */
interface FileRead {
  readonly literals: readonly Literal[];
  /** The module names the file imports, so the database driver is read from the code and not guessed from the SQL. */
  readonly modules: readonly string[];
}

/** The string and template literals of one TypeScript file, in source order, with the lines they open on. */
function literalsOf(text: string, path: string, problems: Problem[], place: (line: number) => Problem): FileRead {
  let ast: unknown;
  try {
    ast = parseTypeScript(text, { sourceType: 'unambiguous', plugins: path.endsWith('.tsx') ? ['typescript', 'jsx'] : ['typescript'], errorRecovery: false });
  } catch (error) {
    const failure = error as Error & { loc?: { line?: number; column?: number } };
    problems.push(place(failure.loc?.line ?? 1));
    return { literals: [], modules: [] };
  }
  const constants = new Map<string, string>();
  const collect = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(collect); return; }
    const held = node as Record<string, unknown>;
    if (held['type'] === 'VariableDeclaration' && held['kind'] === 'const' && Array.isArray(held['declarations'])) {
      for (const declaration of held['declarations'] as Record<string, unknown>[]) {
        const id = declaration['id'] as Record<string, unknown> | undefined;
        const init = declaration['init'] as Record<string, unknown> | undefined;
        if (id?.['type'] === 'Identifier' && typeof id['name'] === 'string' && init?.['type'] === 'StringLiteral' && typeof init['value'] === 'string') constants.set(id['name'], init['value']);
      }
    }
    if (held['type'] === 'ExportNamedDeclaration') collect(held['declaration']);
  };
  // Only top-level string constants are candidates. Shadowed names are removed below; no function is evaluated.
  const program = (ast as { program?: { body?: unknown[] } }).program;
  for (const statement of program?.body ?? []) collect(statement);
  const bindings = new Map<string, number>();
  const countBindings = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(countBindings); return; }
    const held = node as Record<string, unknown>;
    const add = (binding: unknown): void => {
      if (binding === null || typeof binding !== 'object') return;
      const value = binding as Record<string, unknown>;
      // Walk binding positions only. A property key or default expression can reference a name without binding it.
      switch (value['type']) {
        case 'Identifier': {
          const name = value['name'];
          if (typeof name === 'string') bindings.set(name, (bindings.get(name) ?? 0) + 1);
          break;
        }
        case 'ObjectPattern':
          (value['properties'] as unknown[]).forEach(add);
          break;
        case 'ArrayPattern':
          (value['elements'] as unknown[]).forEach(add);
          break;
        case 'ObjectProperty':
          add(value['value']);
          break;
        case 'AssignmentPattern':
          add(value['left']);
          break;
        case 'RestElement':
          add(value['argument']);
          break;
        case 'TSParameterProperty':
          add(value['parameter']);
          break;
      }
    };
    if (held['type'] === 'VariableDeclarator' || held['type'] === 'FunctionDeclaration' || held['type'] === 'FunctionExpression' || held['type'] === 'ClassDeclaration' || held['type'] === 'ClassExpression') add(held['id']);
    if (Array.isArray(held['params'])) held['params'].forEach(add);
    if (held['type'] === 'CatchClause') add(held['param']);
    for (const [key, value] of Object.entries(held)) if (key !== 'loc') countBindings(value);
  };
  countBindings(ast);
  for (const name of constants.keys()) if (bindings.get(name) !== 1) constants.delete(name);
  // Keep replacement text distinct from SQL identifiers and values the source actually writes.
  const staticText = [text, ...constants.values()].join('\n').toLowerCase();
  let placeholder = PLACEHOLDER;
  for (let suffix = 1; staticText.includes(placeholder); suffix += 1) placeholder = `${PLACEHOLDER}${String(suffix)}_`;
  const found: Literal[] = [];
  const modules = new Set<string>();
  const starts = lineStartsOf(text);
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const one of node) walk(one); return; }
    const held = node as Record<string, unknown>;
    const type = held['type'];
    // A module name of an import, a re-export or a `require` call: the code's own statement of its database driver.
    if (type === 'ImportDeclaration' || type === 'ExportNamedDeclaration' || type === 'ExportAllDeclaration') {
      const source = held['source'];
      if (source !== null && typeof source === 'object' && (source as Record<string, unknown>)['type'] === 'StringLiteral' && typeof (source as Record<string, unknown>)['value'] === 'string') modules.add((source as Record<string, unknown>)['value'] as string);
    }
    if (type === 'CallExpression') {
      const callee = held['callee'];
      const args = held['arguments'];
      const argument = Array.isArray(args) && args.length === 1 ? args[0] as Record<string, unknown> : undefined;
      if (callee !== null && typeof callee === 'object' && (callee as Record<string, unknown>)['type'] === 'Identifier' && (callee as Record<string, unknown>)['name'] === 'require'
        && argument?.['type'] === 'StringLiteral' && typeof argument['value'] === 'string') modules.add(argument['value'] as string);
    }
    if (type === 'StringLiteral') {
      const value = held['value'];
      const start = held['start'];
      const end = held['end'];
      if (typeof value === 'string' && typeof start === 'number' && typeof end === 'number') {
        const line = lineAt(starts, start);
        found.push({ text: value, line, sourceLines: stringSourceLines(text.slice(start + 1, end - 1), line), substitutions: [] });
      }
      return;
    }
    if (type === 'TemplateLiteral') {
      const quasis = held['quasis'];
      const expressions = held['expressions'];
      const start = held['start'];
      if (Array.isArray(quasis) && typeof start === 'number') {
        let written = '';
        let allRead = true;
        const line = lineAt(starts, start);
        const sourceLines = [{ offset: 0, line }];
        const substitutions: number[] = [];
        for (const [at, element] of (quasis as unknown[]).entries()) {
          if (at > 0) {
            const expression = Array.isArray(expressions) ? expressions[at - 1] as Record<string, unknown> : undefined;
            const known = expression?.['type'] === 'Identifier' && typeof expression['name'] === 'string' ? constants.get(expression['name']) : undefined;
            if (known === undefined) substitutions.push(written.length);
            written += known ?? placeholder;
          }
          const quasi = element !== null && typeof element === 'object' ? (element as Record<string, unknown>) : undefined;
          const value = quasi?.['value'];
          const held = value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
          // The source text of a quasi is what the SQL parser needs; a cooked value has lost the escapes it wrote.
          const raw = typeof held?.['raw'] === 'string' ? (held['raw'] as string) : typeof held?.['cooked'] === 'string' ? (held['cooked'] as string) : undefined;
          const sourceStart = quasi?.['start'];
          if (raw === undefined || typeof sourceStart !== 'number') { allRead = false; continue; }
          let sourceLine = lineAt(starts, sourceStart);
          sourceLines.push({ offset: written.length, line: sourceLine });
          for (let at = raw.indexOf('\n'); at !== -1; at = raw.indexOf('\n', at + 1)) {
            sourceLines.push({ offset: written.length + at + 1, line: ++sourceLine });
          }
          written += raw;
        }
        if (!allRead) problems.push(place(line));
        else found.push({ text: written, line, sourceLines, substitutions, ...(substitutions.length === 0 ? {} : { placeholder }) });
      }
      return;
    }
    for (const key of Object.keys(held)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'extra' || key === 'leadingComments' || key === 'trailingComments' || key === 'innerComments' || key === 'tokens') continue;
      walk(held[key]);
    }
  };
  walk(ast);
  return { literals: found, modules: [...modules] };
}

// ---- building the model ----------------------------------------------------------------------

/** The table name the SQL writes: `schema.name` when the statement names a schema other than `public`. */
function tableNameOf(relation: PgNode | undefined): string | undefined {
  if (relation === undefined) return undefined;
  const name = relation['relname'];
  if (typeof name !== 'string' || name === '') return undefined;
  const schema = relation['schemaname'];
  // Preserve every statically known schema qualification.
  return typeof schema === 'string' && schema !== '' && schema !== 'public' ? `${schema}.${name}` : name;
}

/** The columns a `PRIMARY KEY` or `UNIQUE` constraint names, from a table-level or column-level constraint. */
function keyColumnsOf(constraint: PgNode): string[] {
  return stringsOf(constraint['keys']);
}

/** The statement's offset of one node, and 0 for a node the parser states none for. */
function offsetOf(node: PgNode, field: string): number {
  const held = node[field];
  return typeof held === 'number' ? held : 0;
}

/** One place's evidence, as a claim or a vertex names it. */
const repositoryRef = (name: string) => ({ kind: 'code.repository', key: { name } });
const fileRefOf = (repository: string, path: string) => ({ kind: 'code.file', key: { path }, keyEdges: { 'code.file-repository': repositoryRef(repository) } });

function evidenceOf({ repository, digest, path, lineStart, lineEnd, commit }: Place) {
  return { target: { kind: 'code.blob', key: { digest } }, source: fileRefOf(repository, path), digest, path, lineStart, lineEnd, ...(commit === undefined ? {} : { commit }) };
}

/** The column a table holds, made on first sight so a later ALTER TABLE can add to it. */
function columnOf(table: Table, name: string, place: Place): Column {
  const held = table.columns.get(name);
  if (held !== undefined) return held;
  const made: Column = { name, type: 'unknown', nullable: true, defaultText: null, primary_key: false, unique: false, checks: [], place };
  table.columns.set(name, made);
  return made;
}

/** The module names a PostgreSQL client is imported by: the driver the code states, never a guess from its SQL. */
const POSTGRES_DRIVERS: ReadonlySet<string> = new Set([
  'pg', 'pg-native', 'pg-promise', 'postgres', 'postgres.js', 'slonik', '@electric-sql/pglite', 'pg-boss',
  'drizzle-orm/node-postgres', 'drizzle-orm/pg-core',
]);

/**
 * The type names PostgreSQL alone states. A type outside this list is no evidence of a dialect: `text`, `bigint` and
 * `numeric` are written the same way by several databases, and the catalogue says nothing rather than guess.
 */
const POSTGRES_TYPES: ReadonlySet<string> = new Set([
  'jsonb', 'jsonpath', 'timestamptz', 'timetz', 'bytea', 'tsvector', 'tsquery', 'hstore', 'macaddr8', 'regclass',
  'regtype', 'regproc', 'pg_lsn', 'pg_snapshot', 'xid', 'xid8', 'cid', 'tid', 'oid', 'int4range', 'int8range',
  'numrange', 'tsrange', 'tstzrange', 'daterange', 'int4multirange', 'int8multirange', 'nummultirange',
  'tsmultirange', 'tstzmultirange', 'datemultirange', 'trigger',
]);

/**
 * What one column's type states of the dialect. The parser writes every type as `pg_catalog`'s own name for it, so the
 * schema says nothing; the name under it is what counts, and only a type PostgreSQL alone holds is the dialect.
 */
function noteTypeDialect(database: Database, typeName: PgNode | undefined): void {
  if (typeName === undefined) return;
  const last = stringsOf(typeName['names']).filter((name) => name !== 'pg_catalog').at(-1);
  if (last !== undefined && POSTGRES_TYPES.has(last)) database.dialect.add(`the type ${last}`);
}

/** One `ColumnDef` added to a table. Its evidence is the statement that states it: the CREATE or the ALTER. */
function readColumn(database: Database, table: Table, definition: PgNode, statementPlace: Place, placeAt: (offset: number) => Place, checkAt: (offset: number) => string | undefined, problems: Problem[], where: (offset: number) => Problem): void {
  const name = definition['colname'];
  if (typeof name !== 'string' || name === '') return;
  const column = columnOf(table, name, statementPlace);
  column.declaration = statementPlace;
  noteTypeDialect(database, only(definition, 'typeName'));
  column.type = typeTextOf(only(definition, 'typeName'));
  const constraints = Array.isArray(definition['constraints']) ? (definition['constraints'] as unknown[]) : [];
  for (const element of constraints) {
    const constraint = only(element, 'Constraint');
    if (constraint === undefined) continue;
    const type = constraint['contype'];
    if (type === 'CONSTR_NOTNULL') column.nullable = false;
    else if (type === 'CONSTR_PRIMARY') { column.primary_key = true; column.nullable = false; addPrimaryKey(table, [name], placeAt(offsetOf(constraint, 'location'))); }
    else if (type === 'CONSTR_UNIQUE') column.unique = true;
    else if (type === 'CONSTR_IDENTITY') column.nullable = false;
    else if (type === 'CONSTR_DEFAULT') {
      const text = expressionTextOf(constraint['raw_expr']);
      if (text === undefined) problems.push(where(offsetOf(constraint, 'location')));
      else column.defaultText = text;
    } else if (type === 'CONSTR_CHECK') {
      const text = checkAt(offsetOf(constraint, 'location'));
      if (text === undefined) problems.push(where(offsetOf(constraint, 'location')));
      else column.checks.push(text);
    } else if (type === 'CONSTR_FOREIGN') {
      readForeignKey(table, constraint, [name], statementPlace, placeAt, problems);
    }
  }
}

/**
 * The columns of a table's primary key, in the order the SQL states them, so a reference that names no column can be
 * proven by them. A second statement of the key is kept out of the order and named as unsupported.
 */
function addPrimaryKey(table: Table, columns: readonly string[], place: Place): void {
  if (columns.length === 0) return;
  if (table.primaryKey.length === 0) table.primaryKey.push(...columns);
  else if (table.primaryKey.join('\u0000') !== columns.join('\u0000')) {
    table.primaryKeyAmbiguous = true;
    table.notes.push(`${place.path}:${place.lineStart}: unsupported second PRIMARY KEY (${columns.join(', ')}): the table states (${table.primaryKey.join(', ')})`);
  }
}

/**
 * One foreign key constraint, read as the pairs the SQL states. A pair whose target the SQL leaves out keeps null, and
 * only the referenced table's stated primary key can fill it; a list of targets that does not pair with the sources is
 * a problem at the constraint's own line, never a guess at which column was meant.
 */
function readForeignKey(table: Table, constraint: PgNode, sources: readonly string[], statementPlace: Place, placeAt: (offset: number) => Place, problems: Problem[]): void {
  const targetTable = tableNameOf(only(constraint, 'pktable'));
  if (targetTable === undefined) return;
  const targets = stringsOf(constraint['pk_attrs']);
  const name = typeof constraint['conname'] === 'string' ? constraint['conname'] : null;
  const line = placeAt(offsetOf(constraint, 'location')).lineStart;
  const named = name === null ? `foreign key (${sources.join(', ')})` : `foreign key ${name}`;
  if (targets.length > 0 && targets.length !== sources.length) {
    problems.push({ repository: statementPlace.repository, path: statementPlace.path, line, message: `${named} joins ${String(sources.length)} column${sources.length === 1 ? '' : 's'} to ${String(targets.length)}: the pairs are not stated one to one` });
    return;
  }
  const pairs: ForeignKeyPair[] = sources.map((source, at) => ({ source, target: targets.length === 0 ? null : targets[at]! }));
  table.foreignKeys.push({ name, targetTable, pairs, place: statementPlace, line });
}

/** One table-level constraint: a primary key, a unique key, a foreign key or a check, added to the table. */
function readTableConstraint(table: Table, constraint: PgNode, statementPlace: Place, placeAt: (offset: number) => Place, checkAt: (offset: number) => string | undefined, problems: Problem[]): void {
  const type = constraint['contype'];
  if (type === 'CONSTR_PRIMARY' || type === 'CONSTR_UNIQUE') {
    const keys = keyColumnsOf(constraint);
    // A UNIQUE key over several columns stays the table's constraint: none of its members is unique on its own.
    if (type === 'CONSTR_UNIQUE' && keys.length > 1) {
      table.constraints.push(`UNIQUE (${keys.join(', ')})`);
      return;
    }
    for (const name of keys) {
      const column = columnOf(table, name, statementPlace);
      if (type === 'CONSTR_PRIMARY') { column.primary_key = true; column.nullable = false; }
      else column.unique = true;
    }
    if (type === 'CONSTR_PRIMARY') addPrimaryKey(table, keys, placeAt(offsetOf(constraint, 'location')));
    return;
  }
  if (type === 'CONSTR_FOREIGN') {
    readForeignKey(table, constraint, stringsOf(constraint['fk_attrs']), statementPlace, placeAt, problems);
    return;
  }
  if (type === 'CONSTR_CHECK') {
    // A table CHECK is the table's constraint, whatever columns its expression names.
    const text = checkAt(offsetOf(constraint, 'location'));
    const line = placeAt(offsetOf(constraint, 'location')).lineStart;
    if (text === undefined) table.notes.push(`unsupported table CHECK at ${statementPlace.path}:${String(line)}`);
    else table.constraints.push(`CHECK (${text})`);
  }
}

interface IndexSource {
  readonly keys: readonly { readonly expression: string | undefined; readonly substituted: boolean }[];
  readonly predicate: string | undefined;
}

/** Read source text from the lexer so index keys and predicates retain quoting and operator precedence. */
function indexSourceOf(tokens: readonly ScanToken[], bytes: Buffer, hasSubstitution: (start: number, end: number) => boolean): IndexSource {
  const keys: IndexSource['keys'][number][] = [];
  const open = tokens.findIndex((token) => token.text === '(');
  let depth = 1;
  let keyStart = open + 1;
  let expression: string | undefined;
  for (let at = keyStart; open >= 0 && at < tokens.length; at += 1) {
    const token = tokens[at]!;
    if (token.text === '(') depth += 1;
    if (token.text === ')') {
      depth -= 1;
      if (depth === 1 && expression === undefined) {
        const first = tokens[keyStart]!;
        // A key expression is either parenthesized or a function call. Modifiers follow the closing parenthesis.
        expression = first.text === '('
          ? bytes.subarray(first.end, token.start).toString('utf8').trim()
          : bytes.subarray(first.start, token.end).toString('utf8').trim();
      }
    }
    if (depth === 0 || (depth === 1 && token.text === ',')) {
      keys.push({ expression, substituted: hasSubstitution(tokens[keyStart]!.start, token.start) });
      expression = undefined;
      keyStart = at + 1;
    }
    if (depth === 0) {
      const where = tokens.slice(at + 1).find((next) => next.text.toUpperCase() === 'WHERE');
      const end = tokens.at(-1);
      const stop = end?.text === ';' ? end.start : end?.end;
      const predicate = where === undefined || stop === undefined || hasSubstitution(where.end, stop)
        ? undefined
        : bytes.subarray(where.end, stop).toString('utf8').trim();
      return { keys, predicate };
    }
  }
  return { keys, predicate: undefined };
}

/** One `IndexStmt` added to its table. */
function readIndex(database: Database, statement: PgNode, place: Place, source: IndexSource, problems: Problem[], placeholder: string | undefined): void {
  const name = statement['idxname'];
  const tableName = tableNameOf(only(statement, 'relation'));
  if (typeof name !== 'string' || name === '' || tableName === undefined) {
    problems.push({ ...place, line: place.lineStart, message: 'the index name or its table could not be read' });
    return;
  }
  const table = tableOf(database, tableName, place);
  const note = (reason: string) => table.notes.push(`${place.path}:${place.lineStart}: ${reason} on index ${name}`);
  const method = typeof statement['accessMethod'] === 'string' ? statement['accessMethod'] : 'btree';
  if (placeholder !== undefined && method.includes(placeholder)) {
    note('the access method is composed at run time');
    return;
  }
  const keys: Index['keys'][number][] = [];
  const params = Array.isArray(statement['indexParams']) ? (statement['indexParams'] as unknown[]) : [];
  for (const [position, element] of params.entries()) {
    const parameter = only(element, 'IndexElem');
    const opclass = stringsOf(parameter?.['opclass']);
    if (opclass.length > 0) {
      table.notes.push(`${place.path}:${place.lineStart}: unsupported operator class on index ${name}: ${opclass.join('.')}`);
      return;
    }
    const column = parameter?.['name'];
    const sourceKey = source.keys[position];
    if (sourceKey === undefined || sourceKey.substituted) {
      note(`could not read key ${position + 1}`);
      return;
    }
    if (typeof column === 'string' && column !== '') {
      keys.push({ column });
      continue;
    }
    const expression = sourceKey.expression;
    if (parameter?.['expr'] === undefined || expression === undefined || expression === '') {
      note(`could not read key ${position + 1}`);
      return;
    }
    keys.push({ expression });
  }
  if (statement['whereClause'] !== undefined && (source.predicate === undefined || source.predicate === '')) {
    note('could not read the WHERE predicate');
    return;
  }
  if (placeholder !== undefined) return;
  const where = statement['whereClause'] === undefined ? null : source.predicate ?? null;
  table.indexes.set(name, { name, unique: statement['unique'] === true, method, keys, where, place });
}

/** Every `TypeName` a statement holds, at any depth: a column's type, a cast's target, a return type. */
function typesOf(node: unknown, found: PgNode[] = [], depth = 0): PgNode[] {
  if (depth > 24 || node === null || typeof node !== 'object') return found;
  if (Array.isArray(node)) {
    for (const one of node) typesOf(one, found, depth + 1);
    return found;
  }
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === 'TypeName' && value !== null && typeof value === 'object' && !Array.isArray(value)) found.push(value as PgNode);
    else typesOf(value, found, depth + 1);
  }
  return found;
}

/**
 * What one statement states of the dialect. Only PostgreSQL's own markers count: its own types (above), a function of
 * the `pg_catalog` or `pg_temp` schema, and the PL/pgSQL language. A statement several databases share states nothing
 * even where they differ in detail — `CREATE TRIGGER`, `CREATE SEQUENCE` and `GENERATED … AS IDENTITY` all exist
 * elsewhere — so the catalogue answers nothing rather than guess (ALX-3016).
 */
function noteStatementDialect(database: Database, statement: PgNode): void {
  for (const typeName of typesOf(statement)) noteTypeDialect(database, typeName);
  const createFunction = only(statement, 'CreateFunctionStmt');
  if (createFunction !== undefined) {
    if (stringsOf(createFunction['funcname']).some((name) => name === 'pg_temp' || name === 'pg_catalog')) database.dialect.add('a pg_catalog function');
    for (const element of Array.isArray(createFunction['options']) ? (createFunction['options'] as unknown[]) : []) {
      const option = only(element, 'DefElem');
      if (option?.['defname'] === 'language' && stringOf(option['arg']) === 'plpgsql') database.dialect.add('the PL/pgSQL language');
    }
  }
}

// These are the TRIGGER_TYPE_* masks in PostgreSQL's pg_trigger.h, also used by libpg_query's raw parse tree.
const TRIGGER_TIMING = new Map([[0, 'AFTER'], [2, 'BEFORE'], [64, 'INSTEAD OF']]);
const TRIGGER_EVENTS = [[4, 'INSERT'], [16, 'UPDATE'], [8, 'DELETE'], [32, 'TRUNCATE']] as const;

function readTrigger(database: Database, node: PgNode, place: Place, problems: Problem[]): void {
  const name = node['trigname'];
  const table = tableNameOf(only(node, 'relation'));
  const functionName = stringsOf(node['funcname']);
  const timing = TRIGGER_TIMING.get(typeof node['timing'] === 'number' ? node['timing'] : 0);
  const mask = typeof node['events'] === 'number' ? node['events'] : 0;
  const events = TRIGGER_EVENTS.filter(([bit]) => (mask & bit) !== 0).map(([, event]) => event);
  if (typeof name !== 'string' || name === '' || table === undefined || functionName.length === 0 || timing === undefined || events.length === 0) {
    problems.push({ ...place, line: place.lineStart, onlyKind: TRIGGER_KIND, message: 'the SQL does not state a static trigger name, target, timing, events and function' });
    return;
  }
  const key = JSON.stringify([table, name]);
  const earlier = database.triggers.get(key);
  if (earlier !== undefined && (node['replace'] !== true || earlier.place.path !== place.path)) {
    if (earlier.timing !== timing || JSON.stringify(earlier.events) !== JSON.stringify(events)
      || JSON.stringify(earlier.functionName) !== JSON.stringify(functionName)) {
      problems.push({ ...place, line: place.lineStart, onlyKind: TRIGGER_KIND, message: `conflicting trigger ${name} on ${table}, also declared at ${earlier.place.repository}/${earlier.place.path}:${earlier.place.lineStart}` });
    }
    return;
  }
  database.triggers.set(key, { name, table, timing, events, functionName, place });
}

function readTriggerBody(database: Database, node: PgNode, literal: number, place: Place, tokens: readonly ScanToken[], hasSubstitution: (start: number, end: number) => boolean, placeholder: string | undefined): void {
  const name = stringsOf(node['funcname']);
  const returnType = stringsOf(only(node, 'returnType')?.['names']);
  // Trigger functions have a zero-argument signature. Arguments on EXECUTE FUNCTION are trigger data.
  if (name.length === 0 || name.some(part => placeholder !== undefined && part.includes(placeholder)) || Array.isArray(node['parameters']) && node['parameters'].length !== 0
    || (returnType.join('.') !== 'trigger' && returnType.join('.') !== 'pg_catalog.trigger')) return;
  const options = Array.isArray(node['options']) ? node['options'].map(element => only(element, 'DefElem')) : [];
  const language = stringOf(options.find(option => option?.['defname'] === 'language')?.['arg'])?.toLowerCase();
  const as = options.find(option => option?.['defname'] === 'as');
  const offset = as === undefined ? undefined : offsetOf(as, 'location');
  const token = offset === undefined ? undefined : tokens.find(token => token.start > offset);
  const items = only(as?.['arg'], 'List')?.['items'];
  const key = JSON.stringify(name);
  const stated = Array.isArray(items) && items.length === 1 ? stringOf(items[0])?.trim() : undefined;
  let availability: BodyAvailability;
  if (language !== 'internal' && language !== 'c' && token?.tokenName === 'SCONST' && (stated?.length ?? 0) > 0) {
    availability = hasSubstitution(token.start, token.end) ? 'body-composed-at-runtime' : null;
  } else availability = 'body-not-in-source';
  const held: TriggerBody = { availability, ...(availability === null && stated !== undefined ? { body: stated } : {}) };
  let bodies = database.triggerBodies.get(key);
  if (bodies === undefined) {
    bodies = { literals: new Map(), published: held };
    database.triggerBodies.set(key, bodies);
  }
  let file = bodies.literals.get(place.path);
  if (file === undefined) {
    file = new Map();
    bodies.literals.set(place.path, file);
  }
  const earlier = file.get(literal);
  // A `CREATE OR REPLACE` later in the same literal replaces what that literal declared: its statements run in order.
  // Every other repeat leaves both declarations standing, because the read cannot prove which one the product runs: two
  // branches of one file, or a second literal, state no one installed body (ALX-3098).
  if (earlier === undefined) file.set(literal, held);
  else if (node['replace'] === true) file.set(literal, held);
  else if (!sameBody(earlier, held)) file.set(literal, { availability: 'ambiguous-definition' });
  bodies.published = publishedBodyOf(bodies.literals);
}

/** Whether two declarations state the same thing of a body: the same reason, and the same text when a body stands. */
function sameBody(left: TriggerBody, right: TriggerBody): boolean {
  return left.availability === right.availability && (left.availability !== null || left.body === right.body);
}

/**
 * The one body every literal of a function agrees on. A literal that already states no one body answers for the whole
 * function, and so does any second answer that differs: the reason is `ambiguous-definition`, never the single answer a
 * null availability would claim (ALX-3074). The comparison happens after each file's own declarations are resolved, so a
 * replacement in one file cannot erase another file's differing body (ALX-3098).
 */
function publishedBodyOf(literals: ReadonlyMap<string, ReadonlyMap<number, TriggerBody>>): TriggerBody {
  let published: TriggerBody | undefined;
  for (const file of literals.values()) {
    for (const held of file.values()) {
      if (held.availability === 'ambiguous-definition') return held;
      if (published === undefined) { published = held; continue; }
      if (!sameBody(published, held)) return { availability: 'ambiguous-definition' };
    }
  }
  return published ?? { availability: 'definition-not-found' };
}

function sqlIdentifier(name: string): string {
  return /^[a-z_][a-z_0-9$]*$/.test(name) ? name : '"' + name.replaceAll('"', '""') + '"';
}

/** The columns and table-level constraints one CREATE TABLE states, added to the table the read holds. */
function readTableBody(database: Database, table: Table, create: PgNode, place: Place, placeAt: (offset: number) => Place, checkAt: (offset: number) => string | undefined, problems: Problem[], where: (offset: number) => Problem): void {
  for (const element of Array.isArray(create['tableElts']) ? (create['tableElts'] as unknown[]) : []) {
    const column = only(element, 'ColumnDef');
    if (column !== undefined) { readColumn(database, table, column, place, placeAt, checkAt, problems, where); continue; }
    const constraint = only(element, 'Constraint');
    if (constraint !== undefined) readTableConstraint(table, constraint, place, placeAt, checkAt, problems);
  }
}

/** One column as two declarations of the same table compare: its type, nullability, default, keys and checks. */
function columnSignature(column: Column): string {
  return JSON.stringify([column.type, column.nullable, column.defaultText, column.primary_key, column.unique, column.checks]);
}

/** The shape a table states now: its columns as signatures, its primary key, its constraints and its foreign keys. */
function shapeOf(table: Table): DeclaredShape {
  return {
    columns: new Map([...table.columns].map(([name, column]) => [name, columnSignature(column)])),
    primaryKey: [...table.primaryKey],
    primaryKeyAmbiguous: table.primaryKeyAmbiguous === true,
    constraints: [...table.constraints],
    foreignKeys: table.foreignKeys.map((key) => JSON.stringify([key.name, key.targetTable, key.pairs.map((pair) => [pair.source, pair.target])])),
  };
}

/** How a repeated declaration differs from the one the read holds, or undefined when the two state the same table. */
function declarationDifference(first: DeclaredShape, second: DeclaredShape): string | undefined {
  const firstName = [...first.columns.keys()].sort(compare);
  const secondName = [...second.columns.keys()].sort(compare);
  // A column both declarations state differently is the substantive conflict: it is named first.
  for (const name of firstName) {
    const other = second.columns.get(name);
    if (other !== undefined && first.columns.get(name) !== other) return `the column ${name} differs`;
  }
  if (firstName.join('\u0000') !== secondName.join('\u0000')) {
    const added = secondName.filter((name) => !firstName.includes(name));
    const missing = firstName.filter((name) => !secondName.includes(name));
    return [
      added.length === 0 ? '' : `it adds the column${added.length === 1 ? '' : 's'} ${added.join(', ')}`,
      missing.length === 0 ? '' : `it states no column ${missing.join(', ')}`,
    ].filter((one) => one !== '').join(' and ');
  }
  if (first.primaryKey.join('\u0000') !== second.primaryKey.join('\u0000') || first.primaryKeyAmbiguous !== second.primaryKeyAmbiguous) return 'its primary key differs';
  if (JSON.stringify(first.constraints) !== JSON.stringify(second.constraints)) return 'its table constraints differ';
  if (JSON.stringify(first.foreignKeys) !== JSON.stringify(second.foreignKeys)) return 'its foreign keys differ';
  return undefined;
}

/**
 * A repeated declaration of a table the read already holds. Two `CREATE TABLE IF NOT EXISTS` statements that state the
 * same columns and constraints declare the same table, so the repeat folds into it and both places stay as its
 * declarations (ALX-3016). Every other repeat is a real conflict, answered with how it differs: a plain `CREATE TABLE`
 * beside it fails a second time a store prepares its schema, so folding that pair would hide a hazard.
 */
function foldDeclaration(database: Database, table: Table, create: PgNode, place: Place, placeAt: (offset: number) => Place, checkAt: (offset: number) => string | undefined): string | undefined {
  if (create['if_not_exists'] !== true) return 'the second declaration is not stated IF NOT EXISTS';
  if (!table.ifNotExists) return 'the first declaration is not stated IF NOT EXISTS';
  const candidate: Table = { database: table.database, name: table.name, schema: table.schema, columns: new Map(), indexes: new Map(), foreignKeys: [], constraints: [], primaryKey: [], notes: [], declarations: [], place, ifNotExists: true };
  const unread: Problem[] = [];
  readTableBody(database, candidate, create, place, placeAt, checkAt, unread, (offset) => ({ ...placeAt(offset), line: placeAt(offset).lineStart, message: '' }));
  if (unread.length > 0) return 'its second declaration could not be read whole';
  // The state the first declaration stated, not the table with the columns its later ALTER TABLEs added: `CREATE TABLE
  // IF NOT EXISTS t(a)` after `ALTER TABLE t ADD b` states the same table as the first declaration of `t(a)` (ALX-3034).
  const difference = declarationDifference(table.stated ?? shapeOf(table), shapeOf(candidate));
  if (difference !== undefined) return difference;
  table.declarations.push(place);
  return undefined;
}

/** The table a database holds, made on first sight so an ALTER TABLE before its CREATE TABLE finds it. */
function tableOf(database: Database, name: string, place: Place): Table {
  const held = database.tables.get(name);
  if (held !== undefined) return held;
  const dot = name.indexOf('.');
  const made: Table = { database: database.name, name, schema: dot < 0 ? null : name.slice(0, dot), columns: new Map(), indexes: new Map(), foreignKeys: [], constraints: [], primaryKey: [], notes: [], declarations: [], place, ifNotExists: false };
  database.tables.set(name, made);
  return made;
}

/**
 * Whether a statement that names this table speaks of the read's session-local `TEMP` table. It does only while the SQL
 * created that name `TEMP` and the read states no table of the product's schema under the same name: a permanent table
 * and a session-local measurement may share a name, and the permanent table keeps its ALTERs and indexes (ALX-3034).
 */
function sessionLocal(database: Database, name: string): boolean {
  return database.sessionTables.has(name) && database.tables.get(name)?.declaration === undefined;
}

/** The database a repository's SQL belongs to, made on first sight. */
function databaseOf(model: Model, repository: string, place: Place): Database {
  const held = model.databases.get(repository);
  if (held !== undefined) return held;
  const made: Database = { name: repository, repository, tables: new Map(), triggers: new Map(), triggerBodies: new Map(), place, dialect: new Set(), sessionTables: new Set() };
  model.databases.set(repository, made);
  return made;
}

/** One statement of a literal, applied to the model. `lineOf` maps a byte offset of the literal to a file line. */
function readStatement(database: Database, statement: PgNode, place: Place, lineOf: (offset: number) => number, checkAt: (offset: number) => string | undefined, problems: Problem[], indexSource: () => IndexSource, placeholder: string | undefined): void {
  const create = only(statement, 'CreateStmt');
  const index = only(statement, 'IndexStmt');
  const alter = only(statement, 'AlterTableStmt');
  // A column's or a constraint's own place inside the statement: the line its name stands on, not the table's first line.
  const placeAt = (offset: number): Place => {
    const line = lineOf(offset);
    return { ...place, lineStart: line, lineEnd: line };
  };
  const where = (offset: number): Problem => ({ ...placeAt(offset), line: placeAt(offset).lineStart, message: 'a value of the statement could not be read as the SQL writes it' });
  noteStatementDialect(database, statement);
  if (create !== undefined) {
    const relation = only(create, 'relation');
    const name = tableNameOf(relation);
    if (name === undefined) {
      problems.push(where(0));
      return;
    }
    // A session-local table is a measurement of this read, never a table of the product's schema (ALX-3016): the SQL
    // creates it `TEMP`, and the statement that makes it stays in the source without ever reaching the catalogue.
    if (relation?.['relpersistence'] === 't') {
      database.sessionTables.add(name);
      return;
    }
    const existing = database.tables.get(name);
    if (existing?.declaration !== undefined) {
      const folded = foldDeclaration(database, existing, create, place, placeAt, checkAt);
      if (folded === undefined) return;
      const message = `unsupported duplicate table declaration ${name}: ${database.repository}/${existing.declaration.path}:${existing.declaration.lineStart} and ${place.repository}/${place.path}:${place.lineStart}; ${folded}; definitions were not merged`;
      existing.notes.push(message);
      problems.push({ repository: place.repository, path: place.path, line: place.lineStart, message });
      return;
    }
    const table = tableOf(database, name, place);
    table.declaration = place;
    table.ifNotExists = create['if_not_exists'] === true;
    table.declarations.push(place);
    readTableBody(database, table, create, place, placeAt, checkAt, problems, where);
    table.stated = shapeOf(table);
    return;
  }
  if (index !== undefined) {
    // An index on a session-local table is session-local too: no table of it stands, so the index names none.
    const indexed = tableNameOf(only(index, 'relation'));
    if (indexed !== undefined && sessionLocal(database, indexed)) return;
    readIndex(database, index, place, indexSource(), problems, placeholder);
    return;
  }
  if (alter !== undefined) {
    const name = tableNameOf(only(alter, 'relation'));
    if (name === undefined) {
      problems.push(where(0));
      return;
    }
    if (sessionLocal(database, name)) return;
    const table = tableOf(database, name, place);
    for (const element of Array.isArray(alter['cmds']) ? (alter['cmds'] as unknown[]) : []) {
      const command = only(element, 'AlterTableCmd');
      if (command === undefined) continue;
      const subtype = command['subtype'];
      if (subtype === 'AT_AddColumn') {
        const definition = only(command['def'], 'ColumnDef');
        if (definition !== undefined) readColumn(database, table, definition, place, placeAt, checkAt, problems, where);
        continue;
      }
      if (subtype === 'AT_AddConstraint') {
        const constraint = only(command['def'], 'Constraint');
        if (constraint !== undefined) readTableConstraint(table, constraint, place, placeAt, checkAt, problems);
        continue;
      }
      problems.push(where(offsetOf(command, 'location')));
    }
    return;
  }
}

/**
 * One literal's SQL, applied to the model. A literal whose first keyword opens a schema statement and that the parser
 * refuses is a problem naming its file and line; a literal that only mentions CREATE or ALTER inside other SQL is read
 * when it parses, and left alone when it does not.
 */
function readLiteral(database: Database, literal: Literal, literalAt: number, place: Place, problems: Problem[], opening: SchemaOpening, tokens: readonly ScanToken[], outsideStaticScope: (place: Place) => void): void {
  let answer: unknown;
  try {
    answer = parsePostgres(literal.text);
  } catch (error) {
    if (opening === false) return;
    problems.push({ repository: place.repository, path: place.path, line: place.lineStart,
      ...(opening === 'trigger' ? { onlyKind: TRIGGER_KIND } : {}),
      message: `the SQL parser refused the literal: ${(error as Error).message.split('\n')[0] ?? 'no cause stated'}` });
    return;
  }
  const statements = answer !== null && typeof answer === 'object' ? (answer as Record<string, unknown>)['stmts'] : undefined;
  if (!Array.isArray(statements) || statements.length === 0) return;
  const bytes = Buffer.from(literal.text, 'utf8');
  const substitutionBytes = literal.substitutions.map(offset => Buffer.byteLength(literal.text.slice(0, offset), 'utf8'));
  const hasSubstitution = (start: number, end: number) => substitutionBytes.some(offset => start <= offset && offset < end);
  const lineAtByte = sourceLinesOf(literal);
  const tokenStarts = tokens.map(token => token.start);
  const checkAt = (offset: number) => checkExpressionAt(tokens, tokenStarts, bytes, offset);
  for (const element of statements) {
    const held = element as Record<string, unknown>;
    const statement = held['stmt'];
    if (statement === null || typeof statement !== 'object') continue;
    const at = typeof held['stmt_location'] === 'number' ? held['stmt_location'] : 0;
    const length = typeof held['stmt_len'] === 'number' ? held['stmt_len'] : 0;
    const start = at <= (tokenStarts[0] ?? 0) ? 0 : lineAt(tokenStarts, at - 1);
    const end = length > 0 ? lineAt(tokenStarts, at + length) : tokens.length;
    const last = tokens[end - 1];
    const statementPlace: Place = { ...place, lineStart: lineAtByte(tokens[start]?.start ?? at), lineEnd: lineAtByte(Math.max(at, (last?.end ?? at) - 1)) };
    const node = statement as PgNode;
    const statementTokens = tokens.slice(start, end);
    const trigger = only(node, 'CreateTrigStmt');
    const index = only(node, 'IndexStmt');
    const declaration = trigger ?? index ?? only(node, 'CreateStmt') ?? only(node, 'AlterTableStmt');
    const isSubstituted = (token: ScanToken) => hasSubstitution(token.start, token.end);
    const substituted = declaration !== undefined && statementTokens.some(isSubstituted);
    const placeholder = substituted ? literal.placeholder : undefined;
    if (substituted) {
      if (hasRuntimeObjectKey(declaration, trigger !== undefined ? 'TRIGGER' : index !== undefined ? 'INDEX' : undefined, statementTokens, isSubstituted)) {
        outsideStaticScope(statementPlace);
        continue;
      }
      problems.push({
        repository: place.repository, path: place.path, line: statementPlace.lineStart,
        ...(trigger === undefined ? {} : { onlyKind: TRIGGER_KIND }),
        message: 'a substitution hides part of a static schema declaration',
      });
      if (trigger !== undefined) continue;
    }
    const fn = only(node, 'CreateFunctionStmt');
    if (trigger !== undefined) readTrigger(database, trigger, statementPlace, problems);
    if (fn !== undefined) readTriggerBody(database, fn, literalAt, place, statementTokens, hasSubstitution, literal.placeholder);
    const readable = placeholder === undefined ? node : withStaticTableMembers(node, placeholder);
    readStatement(database, readable, statementPlace, lineAtByte, checkAt, problems, () => indexSourceOf(statementTokens, bytes, hasSubstitution), placeholder);
  }
}

/**
 * Convert the mapped line starts from code units to parser bytes in one pass. A surrogate pair that crosses a
 * continuation counts as one code point on the line where it started.
 */
function sourceLinesOf(literal: Literal): (offset: number) => number {
  let offset = 0;
  let bytes = 0;
  const starts = literal.sourceLines.map(point => {
    let stop = point.offset;
    const before = literal.text.charCodeAt(stop - 1);
    const after = literal.text.charCodeAt(stop);
    if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) stop += 1;
    bytes += Buffer.byteLength(literal.text.slice(offset, stop));
    offset = stop;
    return bytes;
  });
  return offset => literal.sourceLines[lineAt(starts, offset) - 1]!.line;
}

/** Read CHECK from PostgreSQL's tokens so quoting, operator precedence and nested expressions survive intact. */
function checkExpressionAt(tokens: readonly ScanToken[], starts: readonly number[], bytes: Buffer, offset: number): string | undefined {
  let at = lineAt(starts, offset) - 1;
  if (tokens[at]?.text.toUpperCase() === 'CONSTRAINT') at += 2;
  const open = tokens[at + 1];
  if (tokens[at]?.text.toUpperCase() !== 'CHECK' || open?.text !== '(') return undefined;
  let depth = 1;
  for (let next = at + 2; next < tokens.length; next += 1) {
    const token = tokens[next]!;
    if (token.text === '(') depth += 1;
    if (token.text === ')') {
      depth -= 1;
      if (depth === 0) return bytes.subarray(open.end, token.start).toString('utf8').trim();
    }
  }
  return undefined;
}

/** Keep readable members of a static table when a substitution obscures another member. */
function withStaticTableMembers(statement: PgNode, placeholder: string): PgNode {
  const containsSubstitution = (value: unknown) => JSON.stringify(value)?.includes(placeholder) === true;
  const staticColumn = (column: PgNode): PgNode | undefined => {
    const { constraints, ...definition } = column;
    if (containsSubstitution(definition)) return undefined;
    // Each inline constraint stands on its own. A runtime DEFAULT, CHECK or reference can leave the column readable.
    return Array.isArray(constraints)
      ? { ...definition, constraints: constraints.filter(constraint => !containsSubstitution(constraint)) }
      : column;
  };
  const create = only(statement, 'CreateStmt');
  if (create !== undefined && Array.isArray(create['tableElts'])) {
    const tableElts = create['tableElts'].flatMap(element => {
      const column = only(element, 'ColumnDef');
      if (column === undefined) return containsSubstitution(element) ? [] : [element];
      const readable = staticColumn(column);
      return readable === undefined ? [] : [{ ColumnDef: readable }];
    });
    return { CreateStmt: { ...create, tableElts } };
  }
  const alter = only(statement, 'AlterTableStmt');
  if (alter !== undefined && Array.isArray(alter['cmds'])) {
    const cmds = alter['cmds'].flatMap(element => {
      const command = only(element, 'AlterTableCmd');
      const column = only(command?.['def'], 'ColumnDef');
      if (column === undefined) return containsSubstitution(element) ? [] : [element];
      const readable = staticColumn(column);
      return readable === undefined ? [] : [{ AlterTableCmd: { ...command, def: { ColumnDef: readable } } }];
    });
    return { AlterTableStmt: { ...alter, cmds } };
  }
  return statement;
}

/** Inspect the key of the declared object using its own relation and name tokens. */
function hasRuntimeObjectKey(declaration: PgNode, nameAfter: 'INDEX' | 'TRIGGER' | undefined, tokens: readonly ScanToken[], substituted: (token: ScanToken) => boolean): boolean {
  const relation = only(declaration, 'relation');
  const relationStart = tokens.findIndex(token => token.start === relation?.['location']);
  if (relationStart !== -1) {
    for (let part = relationStart; part < tokens.length; part += 2) {
      if (substituted(tokens[part]!)) return true;
      if (tokens[part + 1]?.text !== '.') break;
    }
  }

  // The parser does not attach a location to index and trigger names. Their grammar puts the name after the
  // object keyword and, for indexes, optional CONCURRENTLY and IF NOT EXISTS.
  if (nameAfter === undefined) return false;
  const name = declaration[nameAfter === 'INDEX' ? 'idxname' : 'trigname'];
  if (typeof name !== 'string') return false;
  let at = tokens.findIndex(token => token.text.toUpperCase() === nameAfter) + 1;
  if (tokens[at]?.text.toUpperCase() === 'CONCURRENTLY') at += 1;
  if (tokens[at]?.text.toUpperCase() === 'IF') at += 3;
  const token = tokens[at];
  return token !== undefined && substituted(token);
}

// ---- the unit's answer -----------------------------------------------------------------------

const CONTENT_READ_CONCURRENCY = 8;

async function extract(unit: Unit, context: ExtractContext): Promise<UnitResult> {
  const inputs = (unit.inputs ?? {}) as {
    patterns?: unknown;
    incompleteFiles?: unknown;
    contract?: { vertices: readonly { kind: string; fields: readonly { name: string }[] }[] };
    edgeOutputs?: readonly { kind: string; from: string; to: string }[];
    /** The repositories this run pinned, each with the commit the host read it at. */
    repositories?: readonly { readonly repository?: unknown; readonly commit?: unknown }[];
  };
  const patterns = Array.isArray(inputs.patterns) && inputs.patterns.length > 0 && inputs.patterns.every((one) => typeof one === 'string' && one !== '')
    ? (inputs.patterns as string[])
    : [];
  const model: Model = { databases: new Map(), problems: [] };
  // The commit each repository is pinned at, as the host states it (ALX-3016): a fact read from a file rests on that
  // revision, so the reader's provenance names it instead of a content digest alone.
  const commits = new Map<string, string>();
  for (const pin of Array.isArray(inputs.repositories) ? inputs.repositories : []) {
    if (pin !== null && typeof pin === 'object' && typeof pin.repository === 'string' && typeof pin.commit === 'string' && pin.commit !== '') commits.set(pin.repository, pin.commit);
  }
  const files: { repository: string; path: string; content: string }[] = [];
  for (const pattern of patterns) {
    const definitions = await context.graph.files(pattern);
    const blobs = await graphFileBlobs(context.graph, definitions);
    const contents: (string | null | undefined)[] = new Array(definitions.length);
    // Why a selected file's text was not read. A file left out of the read is stated, never dropped in silence: the graph
    // read answering no blob and the host refusing the read are different boundaries, and the unit says which one it met.
    const unread: (string | undefined)[] = new Array(definitions.length);
    let nextFile = 0;
    await Promise.all(Array.from({ length: Math.min(CONTENT_READ_CONCURRENCY, definitions.length) }, async () => {
      while (nextFile < definitions.length) {
        const index = nextFile++;
        const file = definitions[index]!;
        // The text is the blob the graph names, read through the host (decision 0037): this plugin holds no environment,
        // and the host routes the read to the core plugin that owns git's store (decision 0038).
        const blob = blobs[index];
        if (typeof blob !== 'string' || blob === '') {
          // The graph read did not return this file's blob in its slice: that is not a claim the store holds no opinion,
          // and no request reached the host, so the cause names the value lookup rather than a refusal.
          contents[index] = undefined;
          unread[index] = 'the graph read returned no blob for this file, so its text was not read';
          continue;
        }
        try {
          const read = await context.read({ repository: String(file.keyEdges?.['code.file-repository']?.key['name'] ?? ''), blob });
          contents[index] = read.binary ? undefined : read.text;
          if (read.binary) unread[index] = 'the host returned this file as binary, so its text was not read';
        } catch {
          // A read the host cannot answer leaves this file out: the other files' facts stand. The host's own words are not
          // repeated here: a refusal it writes may carry a product path and an OS error (`src/plugin/file-reads.ts:92`),
          // and a reader-facing reason names the place and the boundary, never the host's account of it (ALX-2923).
          contents[index] = undefined;
          unread[index] = "the host refused this file's text, so it was not read";
        }
      }
    }));
    for (const [index, file] of definitions.entries()) {
      const repository = String(file.keyEdges?.['code.file-repository']?.key['name'] ?? '');
      const path = String(file.key['path'] ?? '');
      const content = contents[index];
      if (typeof content === 'string' && content !== '') { files.push({ repository, path, content }); continue; }
      const cause = unread[index];
      // The place is stated once per unit by `statedProblems`, so two patterns that select one file cost one problem.
      if (cause !== undefined) model.problems.push({ repository, path, line: 1, message: cause, unread: true });
    }
  }
  const uniqueFiles = [...new Map(files.map((file) => [JSON.stringify([file.repository, file.path]), file])).values()]
    .sort((left, right) => compare(left.repository, right.repository) || compare(left.path, right.path));
  if (uniqueFiles.length > 0) await loadPostgres();
  const snapshots = new Map<string, VertexResult>();
  const about: EdgeResult[] = [];
  const logLimit = 8;
  let outsideStaticScopeCount = 0;
  const outsideStaticScope = (place: Place): void => {
    outsideStaticScopeCount += 1;
    if (outsideStaticScopeCount > logLimit) return;
    const location = `${place.repository}/${place.path}`.slice(0, 512).replace(/[\r\n]/gu, ' ');
    process.stderr.write(`db-schema: ${location}:${String(place.lineStart)}: skipped SQL with a runtime object key\n`);
  };
  context.progress(0, uniqueFiles.length, 'read the file vertices');
  for (const [at, file] of uniqueFiles.entries()) {
    if (at > 0 && at % 32 === 0) await new Promise<void>(resolve => setImmediate(resolve));
    const digest = createHash('sha256').update(file.content).digest('hex');
    const blob = { kind: 'code.blob', key: { digest } };
    if (!snapshots.has(digest)) snapshots.set(digest, { ...blob, values: { content: file.content } });
    const fileRef = { kind: 'code.file', key: { path: file.path }, keyEdges: { 'code.file-repository': repositoryRef(file.repository) } };
    about.push({ kind: 'code.blob-about', from: blob, to: fileRef });
    const commit = commits.get(file.repository);
    const original: Place = { repository: file.repository, path: file.path, digest, lineStart: 1, lineEnd: 1, ...(commit === undefined ? {} : { commit }) };
    const literalProblems: Problem[] = [];
    const literalPlace = (line: number): Problem => ({ repository: file.repository, path: file.path, line, message: 'the TypeScript parser refused the file, so the SQL it holds was not read' });
    const read = literalsOf(file.content, file.path, literalProblems, literalPlace);
    model.problems.push(...literalProblems);
    const database = databaseOf(model, file.repository, original);
    // The code's own driver states the dialect as plainly as its SQL does: a PostgreSQL driver in the repository is
    // PostgreSQL, whatever the statements a single file happens to write.
    if (read.modules.some((module) => POSTGRES_DRIVERS.has(module))) database.dialect.add('the PostgreSQL driver');
    for (const [literalAt, literal] of read.literals.entries()) {
      const scanned = schemaTokensOf(literal.text);
      if (scanned.tokens === undefined) continue;
      const place: Place = { ...original, lineStart: literal.line, lineEnd: literal.line };
      readLiteral(database, literal, literalAt, place, model.problems, scanned.opens, scanned.tokens, outsideStaticScope);
    }
    if ((at + 1) % 32 === 0 || at + 1 === uniqueFiles.length) context.progress(at + 1, uniqueFiles.length, file.path);
  }
  if (outsideStaticScopeCount > logLimit) {
    process.stderr.write(`db-schema: skipped ${String(outsideStaticScopeCount - logLimit)} more declarations with runtime object keys\n`);
  }
  const answer = answerOf(model, [...snapshots.values()], about, unit.unitId, inputs.contract === undefined ? undefined : unit.kind);
  const result: UnitResult = inputs.incompleteFiles === true && answer.end.state === 'complete'
    ? { ...answer, end: { state: 'partial', cause: 'the pinned file inventory is incomplete' } }
    : answer;
  if (inputs.contract === undefined) return result;
  const output = inputs.contract.vertices.find((vertex) => vertex.kind === unit.kind);
  if (output === undefined) throw new Error(`no selected output contract for ${unit.kind}`);
  const fields = new Set(output.fields.map((field) => field.name));
  const edgeOutputs = new Set((inputs.edgeOutputs ?? []).map((edge) => JSON.stringify([edge.kind, edge.from, edge.to])));
  return {
    ...result,
    vertices: result.vertices?.filter((vertex) => vertex.kind === unit.kind || vertex.kind === 'code.blob').map((vertex) => {
      if (vertex.values === undefined) return vertex;
      const selected = Object.fromEntries(Object.entries(vertex.values).filter(([field]) => vertex.kind === 'code.blob' || fields.has(field)));
      // A contract that selects no field of a vertex states no value of it, rather than an empty map.
      return Object.keys(selected).length === 0 ? withoutValues(vertex) : { ...vertex, values: selected };
    }),
    edges: result.edges?.filter((edge) => edge.kind === 'code.blob-about' || edgeOutputs.has(JSON.stringify([edge.kind, edge.from.kind, edge.to.kind]))),
  };
}

/** One vertex as it stands without its values: a contract that selects none of them states none. */
function withoutValues({ values: _values, ...held }: VertexResult): VertexResult {
  return held;
}

/**
 * The pairs one foreign key joins, with the target table's own stated primary key proving a reference that names no
 * column. A primary key that does not pair with the referencing columns is a problem naming the constraint: the first
 * column is never put where the SQL named none.
 */
function pairsOf(foreignKey: ForeignKey, target: Table, named: string): { pairs: readonly { source: string; target: string }[] } | { problem: string } {
  if (foreignKey.pairs.every((pair) => pair.target !== null)) return { pairs: foreignKey.pairs.map((pair) => ({ source: pair.source, target: pair.target! })) };
  if (target.primaryKeyAmbiguous === true) return { problem: `${named} references ${target.name} without naming its columns, and that table states conflicting primary keys: the referenced columns cannot be proven` };
  if (target.primaryKey.length !== foreignKey.pairs.length) {
    const stated = target.primaryKey.length === 0 ? 'that table states no primary key' : `that table's primary key states ${String(target.primaryKey.length)} column${target.primaryKey.length === 1 ? '' : 's'}`;
    return { problem: `${named} references ${target.name} without naming its columns, and ${stated}: the referenced columns cannot be proven` };
  }
  return { pairs: foreignKey.pairs.map((pair, at) => ({ source: pair.source, target: pair.target ?? target.primaryKey[at]! })) };
}

/** The vertices and edges of the model, and how the unit ended. */
function answerOf(model: Model, vertices: VertexResult[], edges: EdgeResult[], unitId: string, kind: string | undefined): UnitResult {
  const databases = [...model.databases.values()].sort((left, right) => compare(left.name, right.name));
  const databaseRef = (database: Database) => ({ kind: DATABASE_KIND, key: { name: database.name }, keyEdges: { 'code.database-repository': repositoryRef(database.repository) } });
  const tableRef = (database: Database, name: string) => ({ kind: TABLE_KIND, key: { name }, keyEdges: { 'code.table-database': databaseRef(database) } });
  const columnRef = (database: Database, table: string, name: string) => ({ kind: COLUMN_KIND, key: { name }, keyEdges: { 'code.column-table': tableRef(database, table) } });
  for (const database of databases) {
    for (const trigger of database.triggers.values()) {
      if (sessionLocal(database, trigger.table) || trigger.table.startsWith('pg_temp.')) continue;
      const { name, timing, events, functionName, place } = trigger;
      if (timing === 'INSTEAD OF' || database.tables.get(trigger.table)?.declaration === undefined) {
        const reason = timing === 'INSTEAD OF' ? 'its target is a view' : 'the read found no table declaration for its target';
        model.problems.push({ ...place, line: place.lineStart, onlyKind: TRIGGER_KIND, message: `trigger ${name} cannot be attached to a table page for ${trigger.table}: ${reason}` });
        continue;
      }
      const availability = database.triggerBodies.get(JSON.stringify(functionName));
      vertices.push({ kind: TRIGGER_KIND, key: { name }, keyEdges: { 'code.trigger-table': tableRef(database, trigger.table) },
        values: { timing, events, function_name: functionName.map(sqlIdentifier).join('.'), body_unavailable: availability === undefined ? 'definition-not-found' : availability.published.availability }, evidence: evidenceOf(place) });
    }
    if (database.tables.size === 0) continue;
    vertices.push({ ...databaseRef(database), values: databaseValuesOf(database), evidence: evidenceOf(database.place) });
    const tables = [...database.tables.values()].sort((left, right) => compare(left.name, right.name));
    for (const table of tables) {
      const ref = tableRef(database, table.name);
      const declared = table.declaration ?? table.place;
      vertices.push({ ...ref, values: tableValuesOf(database, table), evidence: evidenceOf(declared) });
      // Every place that declares the table is an edge of its own: a folded repeat keeps both its sources (ALX-3016).
      const places = table.declarations.length === 0 ? [declared] : table.declarations;
      // One `code.declared-in` edge per file: the host's edge identity is [kind, from, to, discriminator], and two
      // identical declarations in one file would state the same edge twice and lose the whole answer to
      // `duplicate-edge`. Every place stays in `declarations`, so no locator is lost (ALX-3034).
      const seen = new Set<string>();
      for (const place of places) {
        const key = JSON.stringify([place.repository, place.path]);
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({ kind: DECLARED_IN, from: ref, to: { kind: 'code.file', key: { path: place.path }, keyEdges: { 'code.file-repository': repositoryRef(place.repository) } }, evidence: evidenceOf(place) });
      }
      for (const column of [...table.columns.values()].sort((left, right) => compare(left.name, right.name))) {
        const child = columnRef(database, table.name, column.name);
        const declared = column.declaration ?? column.place;
        vertices.push({ ...child, values: columnValuesOf('', column), evidence: evidenceOf(declared) });
        edges.push({ kind: HAS_COLUMN, from: ref, to: child, evidence: evidenceOf(declared) });
      }
      for (const index of [...table.indexes.values()].sort((left, right) => compare(left.name, right.name))) {
        const child = { kind: INDEX_KIND, key: { name: index.name }, keyEdges: { 'code.index-table': ref } };
        vertices.push({ ...child, values: indexValuesOf(table, index), evidence: evidenceOf(index.place) });
        edges.push({ kind: HAS_INDEX, from: ref, to: child, evidence: evidenceOf(index.place) });
        for (const [position, key] of index.keys.entries()) {
          if (!('column' in key)) continue;
          const name = key.column;
          if (!table.columns.has(name)) {
            model.problems.push({ repository: index.place.repository, path: index.place.path, line: index.place.lineStart, message: `index ${index.name} names missing column ${name}` });
            continue;
          }
          edges.push({ kind: 'code.index-columns', from: child, to: columnRef(database, table.name, name), discriminator: String(position), values: { position }, evidence: evidenceOf(index.place) });
        }
      }
    }
    for (const table of tables) {
      const occurrences = new Map<string, number>();
      const statedNames = new Set<string>();
      for (const foreignKey of table.foreignKeys) {
        const where = { repository: foreignKey.place.repository, path: foreignKey.place.path, line: foreignKey.line };
        const named = foreignKey.name === null ? `foreign key (${foreignKey.pairs.map((pair) => pair.source).join(', ')})` : `foreign key ${foreignKey.name}`;
        const target = database.tables.get(foreignKey.targetTable);
        if (target === undefined) {
          model.problems.push({ ...where, message: `${named} references the table ${foreignKey.targetTable}, and the SQL declares no such table` });
          continue;
        }
        const resolved = pairsOf(foreignKey, target, named);
        if ('problem' in resolved) {
          model.problems.push({ ...where, message: resolved.problem });
          continue;
        }
        const missingSource = resolved.pairs.find(pair => table.columns.get(pair.source)?.declaration === undefined);
        const missingTarget = resolved.pairs.find(pair => target.columns.get(pair.target)?.declaration === undefined);
        const pairNames = resolved.pairs.map(pair => [pair.source, pair.target]);
        const problem = missingSource !== undefined ? `names the column ${missingSource.source}, and the table ${table.name} declares none`
          : missingTarget !== undefined ? `references the column ${target.name}.${missingTarget.target}, and the SQL declares none`
          : new Set(pairNames.map(pair => JSON.stringify(pair))).size !== pairNames.length ? 'states the same column pair more than once'
          : foreignKey.name !== null && statedNames.has(foreignKey.name) ? 'repeats a constraint name already declared on the table'
          : undefined;
        if (problem !== undefined) {
          model.problems.push({ ...where, message: `${named} ${problem}` });
          continue;
        }
        // Number identical unnamed mappings in declaration order, independently of other mappings and file line edits.
        let discriminator: string;
        if (foreignKey.name === null) {
          const signature = JSON.stringify([target.name, pairNames]);
          const occurrence = occurrences.get(signature) ?? 0;
          occurrences.set(signature, occurrence + 1);
          discriminator = JSON.stringify(['unnamed', target.name, pairNames, occurrence]);
        } else {
          statedNames.add(foreignKey.name);
          discriminator = JSON.stringify(['named', foreignKey.name]);
        }
        for (const [position, pair] of resolved.pairs.entries()) {
          edges.push({ kind: FOREIGN_KEY, from: columnRef(database, table.name, pair.source), to: columnRef(database, target.name, pair.target), discriminator, values: { constraint: foreignKey.name, target_column: pair.target, position }, evidence: evidenceOf(foreignKey.place) });
        }
      }
    }
  }
  const problems = kind === undefined ? model.problems : model.problems.filter(problem => problem.onlyKind === undefined || problem.onlyKind === kind);
  return { vertices, edges, ...answeredProblems(problems, unitId) };
}

/**
 * The longest `unit-N` request id a host writes: a host counts its ids in a JavaScript number, and a count that reached
 * sixteen decimal digits is the last one such a number holds whole (2^53), so no host writes a longer id. Reserving the
 * longest one is this answer's own caution, never a new limit of the protocol.
 */
const HOST_UNIT_ID = `unit-${'9'.repeat(16)}`;

/** The most a cause count can weigh: the largest sixteen-digit number a host's own counter can reach. */
const WIDEST_COUNT = 10 ** 16 - 1;

/**
 * The words a partial answer ends with: how many places it holds and, where some could not be stated, how many. The place
 * list itself is the answer's `problems`, which the core records beside the cause (`src/fill/plugin-turns.ts:1446`), so
 * the cause repeats none of it.
 */
function problemsCause(total: number, stated: number, omitted: number): string {
  const places = `${String(total)} problem${total === 1 ? '' : 's'} left the read incomplete`;
  return omitted === 0 ? places : `${places}: ${String(stated)} stated, ${String(omitted)} omitted, because one answer may not pass ${String(PLUGIN_MESSAGE_BYTES)} bytes`;
}

/**
 * The places one answer states, and the end it reaches with them. The whole answer is weighed as the host reads it — the
 * JSON-RPC envelope, the id it answers by, the unit id, the places and the end — against the one-message bound the host
 * holds (`src/plugin/host-limits.ts`), because a longer line stops the plugin instead of failing the unit (ALX-2923,
 * ALX-2925). The places are ranked and deduplicated first, so which of them fit never depends on the order the read met
 * them in; the ones that do not fit are counted in the cause, never dropped in silence. An answer that fits no place at
 * all still ends `partial` with the whole count, never `complete` over a read that reached nothing.
 */
function answeredProblems(problems: readonly Problem[], unitId: string): Pick<UnitResult, 'problems' | 'end'> {
  const stated = statedProblems(problems);
  if (stated.length === 0) return { end: { state: 'complete' } };
  const total = stated.length;
  // What the answer holds besides the places: its envelope, the longest id a host may answer by, and the widest cause it
  // may write — sixteen decimal digits for each count in it.
  const frameBytes = (carried: readonly Problem[], shown: number, omitted: number): number => Buffer.byteLength(JSON.stringify({
    jsonrpc: '2.0', id: HOST_UNIT_ID, result: { unitId, problems: carried, end: { state: 'partial', cause: problemsCause(total, shown, omitted) } },
  }), 'utf8');
  let budget = PLUGIN_MESSAGE_BYTES - frameBytes([], WIDEST_COUNT, WIDEST_COUNT);
  const carried: Problem[] = [];
  for (const problem of stated) {
    // One record as the list writes it, and the comma ahead of it when it is not the first: each is weighed once, and the
    // list is never serialized again as it grows.
    const bytes = Buffer.byteLength(JSON.stringify(problem), 'utf8') + (carried.length === 0 ? 0 : 1);
    if (bytes > budget) break;
    budget -= bytes;
    carried.push(problem);
  }
  return { ...(carried.length === 0 ? {} : { problems: carried }), end: { state: 'partial', cause: problemsCause(total, carried.length, total - carried.length) } };
}

/**
 * The places a unit states, once each and in one order: one `Set` per unit holds the places already stated, so a file two
 * patterns select is stated once and the accounting grows with the number of places, never with the square of it. Every
 * place is written as the protocol's own shape: the reader's internal record of a place carries the source it came from,
 * and a fact about the file that is not a place never travels as one.
 *
 * One file the read did not reach is one place, however many patterns selected it, while a fault in a text the read took
 * keeps its own line and its own words. The order is the reader's own — repository and path by code point, then the line
 * as a number, then the words — so a place's position never depends on the order the patterns selected it in.
 */
function statedProblems(problems: readonly Problem[]): Problem[] {
  const seen = new Set<string>();
  const stated: Problem[] = [];
  for (const problem of problems) {
    const key = problem.unread === true
      ? JSON.stringify(['unread', problem.repository, problem.path])
      : JSON.stringify([problem.repository, problem.path, problem.line, problem.message]);
    if (seen.has(key)) continue;
    seen.add(key);
    stated.push({ repository: problem.repository, path: problem.path, line: problem.line, message: problem.message });
  }
  return stated.sort(placeOrder);
}

/** The order one stated place stands in: its repository and path by code point, then its line, then its words. */
function placeOrder(left: Problem, right: Problem): number {
  return codePointOrder(left.repository, right.repository)
    || codePointOrder(left.path, right.path)
    || left.line - right.line
    || codePointOrder(left.message, right.message);
}

// ---- one entity's values ---------------------------------------------------------------------

/**
 * One entity's field values, by field name. They are assembled here, in one function per kind, and nowhere else: protocol
 * `madarch.plugins/3` reconciles one `values` map per entity with one evidence list instead of `attributes` and `claims`, so
 * a move to it changes `vertexOf` and the declaration's field markers alone, never the reading below.
 */
type Values = Readonly<Record<string, unknown>>;

/** A table's values: the schema the SQL names (null for `public`). Its database stands in its key, not as a value. */
function tableValuesOf(_database: Database, table: Table): Values {
  return { schema: table.schema, unsupported: table.notes.join("\n") || null, constraint: table.constraints };
}

/**
 * A database's values: what this reader can state about the migrations of the database it read. It reads the SQL of
 * TypeScript literals and no migration source, so it answers `not-described` — `none` would claim a source listed the
 * migrations and held none, which this reader never sees. The DBMS is PostgreSQL only when the read met a statement,
 * type or driver that states it (ALX-3016); otherwise it states none rather than guess from a shared syntax.
 */
function databaseValuesOf(database: Database): Values {
  return { migrations: NOT_DESCRIBED, dbms: database.dialect.size === 0 ? null : 'PostgreSQL' };
}

/** A column's values: its type, whether it admits null, its default, its key flags and its checks. Its table is its key. */
function columnValuesOf(_tableKey: string, column: Column): Values {
  return { type: column.type, nullable: column.nullable, default: column.defaultText, primary_key: column.primary_key, unique: column.unique, check: column.checks };
}

/** An index's values. Its table is part of its key, and named columns are edges. */
function indexValuesOf(table: Table, index: Index): Values {
  const expressions = index.keys.flatMap((key) => 'expression' in key ? [key.expression] : []);
  const keyParts = index.keys.map((key, position) => {
    if ('expression' in key) return { position, key: key.expression };
    const type = table.columns.get(key.column)?.type;
    return { position, key: key.column, ...(type === undefined ? {} : { type }) };
  });
  return { unique: index.unique, method: index.method, expressions, key_parts: keyParts, where: index.where };
}

/** Code point order, as the host orders keys. */
function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

// ---- the declaration -------------------------------------------------------------------------

/** One field of the declaration: a field the plugin states of the entities it reads from the SQL it parses. */
type Field = { readonly name: string; readonly type: 'text' | 'integer' | 'bigint' | 'boolean' | 'timestamp' | 'json'; readonly meaning: string; readonly example: unknown; readonly required: boolean };

/** One field the plugin states, as its contract and the manifest binding name it. */
function field(name: string, type: Field['type'], meaning: string, example: unknown, required: boolean): Field {
  return { name, type, meaning, example, required, ...(type === 'json' ? { schema: { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'array', items: { type: 'string' } } } : {}) };
}

const CONTRACT = {
  vertices: [
{"kind": "code.blob", "key": ["digest"], "fields": [{"name": "digest", "type": "text", "meaning": "SHA-256 of the exact UTF-8 content.", "example": "0000000000000000000000000000000000000000000000000000000000000000", "required": true}, {"name": "content", "type": "text", "meaning": "The immutable source text.", "example": "source", "required": true}], "evidence": {"immutable": true, "digestField": "digest", "contentField": "content", "digestAlgorithm": "sha256"}},
    {
      kind: DATABASE_KIND,
      keyEdges: [{ role: 'code.database-repository', edge: 'code.database-repository', direction: 'from', onDelete: 'restrict' }],
      key: ['name'],
      fields: [
        field('name', 'text', 'The database a code repository\'s SQL writes to, named after the repository.', 'madarch', true),
        field('migrations', 'text', 'What the read can state of the database\'s migrations: "none" when a source that lists them was read and holds none, "not-described" when the sources read do not describe them; this reader of TypeScript SQL literals reads no migration source and answers "not-described".', NOT_DESCRIBED, true),
        field('dbms', 'text', 'The database management system the read states: "PostgreSQL" when the SQL, its types or the code\'s driver say so, null when nothing the read met states a dialect.', 'PostgreSQL', false),
      ],
    },
    {
      kind: TABLE_KIND,
      key: ['name'],
      keyEdges: [{ role: 'code.table-database', edge: 'code.table-database', direction: 'from', onDelete: 'restrict' }],
      fields: [
        field('name', 'text', 'The table\'s name, schema-qualified when the SQL names a schema other than public.', 'node', true),
        field('schema', 'text', 'The schema the table stands in, when the SQL names one other than public.', 'graph', false),
        field('unsupported', 'text', 'Unsupported SQL and ambiguous declarations that prevent a complete table description.', 'src/schema.ts:12: unsupported operator class on index term_prefix: text_pattern_ops', false),
        field('constraint', 'json', 'The constraints the SQL states for the table as a whole, as it writes them: its CHECK expressions and its composite UNIQUE keys.', ['UNIQUE (a, b)', 'CHECK (a <> b)'], false),
      ],
    },
    {
      kind: COLUMN_KIND,
      keyEdges: [{ role: 'code.column-table', edge: 'code.column-table', direction: 'from', onDelete: 'restrict' }],
      key: ['name'],
      fields: [
        field('name', 'text', 'The column\'s name.', 'kind_id', true),
        field('type', 'text', 'The column\'s type, as the SQL writes it.', 'bigint', true),
        field('nullable', 'boolean', 'Whether the column admits null.', false, true),
        field('default', 'text', 'The column\'s default value, as the SQL writes it; null when it has none.', 'gen_random_uuid()', false),
        field('primary_key', 'boolean', 'Whether the column is part of the table\'s primary key.', true, true),
        field('unique', 'boolean', 'Whether the column alone is unique.', false, true),
        field('check', 'json', 'The CHECK expressions the column holds, as the SQL writes them.', ['line_end >= line_start'], false),
      ],
    },
    {
      kind: INDEX_KIND,
      keyEdges: [{ role: 'code.index-table', edge: 'code.index-table', direction: 'from', onDelete: 'restrict' }],
      key: ['name'],
      fields: [
        field('name', 'text', 'The index\'s name.', 'edge_once', true),
        field('unique', 'boolean', 'Whether the index is unique.', true, true),
        field('method', 'text', 'The PostgreSQL index access method, with btree as the default.', 'btree', false),
        field('expressions', 'json', 'The index key expressions in their declared order, as written in SQL.', ['lower(name)'], false),
        field('key_parts', 'json', 'The index keys in DDL order, with zero-based positions and named column types when known.', [{ position: 0, key: 'lower(name)' }], false),
        field('where', 'text', 'The predicate of a partial index, as the SQL writes it; null when it covers every row.', 'parent IS NULL', false),
      ],
    },
    {
      kind: TRIGGER_KIND,
      keyEdges: [{ role: 'code.trigger-table', edge: 'code.trigger-table', direction: 'from', onDelete: 'restrict' }],
      key: ['name'],
      fields: [
        field('name', 'text', 'The name the SQL gives the trigger.', 'entry_guard', true),
        field('timing', 'text', 'When the trigger runs: BEFORE, AFTER or INSTEAD OF.', 'BEFORE', true),
        field('events', 'json', 'The database events that fire the trigger.', ['INSERT', 'UPDATE'], true),
        field('function_name', 'text', 'The name and any qualification stated by EXECUTE FUNCTION or EXECUTE PROCEDURE.', 'audit.guard', true),
        field('body_unavailable', 'text', 'Why the read cannot establish a static source body for the named function; null when it can.', 'definition-not-found', false),
      ],
    },
  ],
  edges: [
{"kind": "code.blob-about", "from": "code.blob", "to": ["code.file", "code.repository"], "cardinality": {"from": "many", "to": "many"}, "labels": {"en": {"out": "captures", "in": "captured by"}, "ru": {"out": "снимок", "in": "снят в"}}, "fields": []},
    ...[['code.database-repository', DATABASE_KIND, 'code.repository'], ['code.table-database', TABLE_KIND, DATABASE_KIND], ['code.column-table', COLUMN_KIND, TABLE_KIND], ['code.index-table', INDEX_KIND, TABLE_KIND]].map(([kind, from, to]) => ({ kind: kind!, from: from!, to: to!, cardinality: { from: 'many' as const, to: 'one' as const }, labels: { en: { out: 'belongs to', in: 'contains' }, ru: { out: 'принадлежит', in: 'содержит' } } })),
    { kind: 'code.trigger-table', from: TRIGGER_KIND, to: TABLE_KIND, cardinality: { from: 'many', to: 'one' }, labels: { en: { out: 'of table', in: 'has trigger' }, ru: { out: 'таблицы', in: 'имеет триггер' } } },
    { cardinality: {from:'many',to:'many'}, labels:{en:{out:'includes',in:'included in'},ru:{out:'содержит',in:'входит в'}}, kind: 'code.index-columns', from: INDEX_KIND, to: COLUMN_KIND, fields: [field('position', 'integer', 'The column position in the index.', 0, true)] },
    { cardinality:{from:'many',to:'one'},labels:{en:{out:'has column',in:'column of'},ru:{out:'содержит столбец',in:'столбец таблицы'}}, kind: HAS_COLUMN, from: TABLE_KIND, to: COLUMN_KIND },
    { cardinality:{from:'many',to:'one'},labels:{en:{out:'has index',in:'index of'},ru:{out:'содержит индекс',in:'индекс таблицы'}}, kind: HAS_INDEX, from: TABLE_KIND, to: INDEX_KIND },
    {
      cardinality:{from:'many',to:'many'},labels:{en:{out:'references',in:'referenced by'},ru:{out:'ссылается на',in:'имеет ссылку от'}},
      kind: FOREIGN_KEY,
      from: COLUMN_KIND,
      to: COLUMN_KIND,
      fields: [
        field('constraint', 'text', 'The name the SQL gives the foreign key, when it names one.', 'edge_kind_id_fkey', false),
        field('target_column', 'text', 'The referenced column name.', 'id', true),
        field('position', 'integer', 'The place of this column pair in the foreign key, counted from 0 in the order the constraint states its pairs.', 0, true),
      ],
    },
    { cardinality:{from:'many',to:'many'},labels:{en:{out:'declared in',in:'declares'},ru:{out:'объявлена в',in:'объявляет'}}, kind: DECLARED_IN, from: TABLE_KIND, to: 'code.file' },
  ],
};

await definePlugin({
  name: 'db-schema',
  version: '1.0.0',
  // The graph's file vertices and their content, and no repository: the files producer alone reads the source.
  graph: true,
  contract: CONTRACT,
  extract,
});
