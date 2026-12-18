/**
 * Reading a product's identity back from its manifest, and writing the two
 * manifest changes madarch's lifecycle commands make (decision 0021: the
 * product repository format is madarch's published contract; the manifest's
 * schema is the contract's, read by madarch's own code). `workspace.yaml` is
 * how madarch and an agent recognise a product repository: its
 * `schemaVersion`, `id` and `name` are never renamed, and a field this
 * madarch does not know is ignored, so a manifest written by a later
 * madarch still opens.
 *
 * The reader refuses — never defaults, never logs — a folder holding no
 * manifest, a manifest that cannot be read, and a manifest that is not the
 * plain subset of YAML the schema version is written in: block mappings,
 * block sequences of mappings, plain and quoted scalars and comments; an
 * anchor, an alias, a tag, a flow collection, a second document, a duplicate
 * field and an alias standing where a field's name goes are each refused,
 * since a manifest is meant to read the same to a person and to a tool.
 * Beyond the syntax: a schema version this madarch does not know, a missing
 * or empty `id`, a `name` that is not a word, a `skills` field that is not
 * `<set>: <version>` lines, and a `repos` item that names no folder name, no
 * url, or a folder name another item already took — each refusal naming the
 * manifest file and the line where it is known. The words are the contract's
 * conformance cases (`examples/contract/manifest-cases.json`), and the
 * examples' products under `examples/contract/` are folders this reader
 * opens.
 */
import { basename, dirname, join, resolve } from 'node:path';
import { withSpanSync } from '../obs/trace.js';
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { porcelainStatus, runGit, sameFolder, type GitEnv } from './git.js';
import { isMap, isScalar, isSeq, parseDocument, YAMLMap, YAMLSeq, type Document, type Node } from 'yaml';
import { MANIFEST_CONTRACT } from '../graph/manifest-contract.js';
import { withAssertionContract } from '../graph/system-contract.js';
import { CATALOG_FILES, embeddedCatalogueValue } from '../knowledge/catalog-assets.js';
import { conceptPrefixOf } from '../knowledge/catalog.js';
import { workingTreeFiles } from '../plugin/product-files.js';
import { kindDeclarationAtPath } from './manifest/paths.js';
import { readKindsFrom } from './manifest/kinds.js';
import { byCodePoint } from '../model/order.js';
import { lineOf, lineOfIndex, manifestLines as LINES } from '../model/yaml-position.js';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

/** The schema version madarch writes and reads; the folder layout is fixed by it alone. */
export const PRODUCT_SCHEMA_VERSION = 1;
/** The manifest's file, at a product folder's root. */
export const MANIFEST_FILE = 'workspace.yaml';

const instructionImport = '@AGENTS.md';
const instructionMarkdown = unified().use(remarkParse);

function hasAgentInstructionImport(text: string): boolean {
  const lines = text.split('\n');
  return instructionMarkdown.parse(text).children.some(block => block.type === 'paragraph' && block.children.some(node => {
    if (node.type !== 'text' || node.position === undefined) return false;
    const { start, end } = node.position;
    for (let line = start.line; line <= end.line; line++) {
      const source = lines[line - 1]!;
      if (source.trim() !== instructionImport) continue;
      const column = source.indexOf(instructionImport) + 1;
      if ((line > start.line || column >= start.column) && (line < end.line || column + instructionImport.length <= end.column)) return true;
    }
    return false;
  }));
}

/** Keep the user's Markdown and add one active import when their instructions have none. */
export function ensureAgentInstructionImport(text: string): string {
  if (text === '') return `${instructionImport}\n`;
  if (hasAgentInstructionImport(text)) return text;
  const appended = `${text}${text.endsWith('\n') ? '\n' : '\n\n'}${instructionImport}\n`;
  // An unclosed example fence can make an appended line part of its code block.
  return hasAgentInstructionImport(appended) ? appended : `${instructionImport}\n\n${text}`;
}

/** One declared code repository of a product's manifest. */
interface ProductRepo {
  /** The folder under `repos/` the repository is cloned into. */
  name: string;
  /** The optional origin used to clone it; a linked checkout may have none. */
  url?: string;
  /** True when this entry points at an existing local checkout. */
  linked?: boolean;
  /** True when the checkout was moved into the product's repositories folder. */
  moved?: boolean;
  /** The branch the clone is taken from, when the manifest declares it. */
  branch?: string;
}

/** The set versions a manifest pins beside the `skills` field, as `<set>: <version>` lines. */
type ProductSkills = Record<string, string>;

/** A product folder, read: where it is, and the fields that never change. */
export interface ProductIdentity {
  /** The full path of the product folder the manifest was read in. */
  folder: string;
  /** The identifier given at creation; kept for the product's life. */
  id: string;
  /** The product's name: the folder's name for a draft. */
  name: string;
  /** The schema version the manifest was written in. */
  schemaVersion: typeof PRODUCT_SCHEMA_VERSION;
  /** The sets the manifest pins, as `shady2k: <version>` lines; empty when none. */
  skills: ProductSkills;
  /** The code repositories the manifest declares; empty when none. */
  repos: ProductRepo[];
}

/** A refusal: the manifest file, the line where it is known, and the words a reader prints. */
export interface ManifestRefusal {
  ok: false;
  file: string;
  line: number;
  message: string;
}

/** How reading a product folder ended; a refusal names the file and its line. */
export type ProductLocation = Pick<ProductIdentity, 'folder' | 'id' | 'name'>;

export type ProductRead =
  | { ok: true; product: ProductIdentity }
  | ManifestRefusal;

/** A word quoted shell-safely is not needed here; a YAML word is, so the manifest's own quoting is used. */

// ---- the plain subset of YAML the manifest is written in -------------------

/**
 * The line each field of a mapping, and each item of a sequence, was written
 * on: a refusal names the line, so the reader records it as it parses. Kept
 * outside the value itself, so a caller sees plain objects and arrays.
 */
export { lineOf } from '../model/yaml-position.js';

/** A refusal in the subset's own shape, for the parse below and its callers. */
const refusal = (file: string, line: number, message: string): ManifestRefusal =>
  ({ ok: false, file, line, message });

/** How one parsed value stands in a message: as YAML would read it back. */
const shown = (value: unknown): string => (value === undefined ? 'nothing' : JSON.stringify(value));

const isItemLine = (content: string): boolean => /^-(\s|$)/.test(content);

/**
 * The manifest's lines, the blank ones and the comment-only ones gone: each
 * kept line with its indentation and its number. Indentation is spaces; a tab
 * in it is refused, since a tab means one thing to one reader and another to
 * the next.
 */
function readLines(text: string, file: string): { ok: true; tokens: { indent: number; content: string; line: number }[] } | ManifestRefusal {
  const kept: { indent: number; content: string; line: number }[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = i + 1;
    const body = lines[i]!.replace(/\s+$/, '');
    if (body.trim() === '') continue;
    const indentText = body.match(/^[ \t]*/)![0];
    if (indentText.includes('\t'))
      return refusal(file, line, `the manifest ${file} indents with a tab on line ${line}: a manifest is indented with spaces`);
    const content = body.slice(indentText.length);
    if (content.startsWith('#')) continue;
    if (content === '---' || content === '...' || /^(---|\.\.\.) /.test(content))
      return refusal(file, line, `the manifest ${file} opens another document on line ${line}: a manifest is one document`);
    kept.push({ indent: indentText.length, content, line });
  }
  return { ok: true, tokens: kept };
}

/**
 * A quotation mark opens a quoted scalar where the scalar's text begins, and
 * nowhere else: an apostrophe or a double quote after a plain character has
 * begun is the plain character it is — the name O'Reilly — and it never
 * opens or closes a quoted reading. A quote standing in the token's opening
 * place starts a quoted reading that walks to its own close, escapes and
 * doubled quotes in it, and a `#` inside that reading is the value's own
 * character. Anywhere else a `#` after whitespace or the line's start is
 * where a comment begins.
 */

/**
 * The end of a scalar's text where a comment starts, or the whole of it. A
 * `#` inside a quoted value is the value's own character — a product called
 * `Draft # part` is called that — so quotes are walked, escapes and all.
 */
export function cutComment(text: string): string {
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote !== null) {
      if (quote === '"' && ch === '\\') { i++; continue; }
      if (ch === quote) {
        if (quote === "'" && text[i + 1] === "'") { i++; continue; }
        quote = null;
      }
      continue;
    }
    if (ch !== ' ' && ch !== '\t')    if ((ch === "'" || ch === '"') && onlySpacesBefore(text, i)) { quote = ch; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(text[i - 1]!))) return text.slice(0, i);
  }
  return text;
}

/**
 * Whether everything before index i is spaces and tabs: only there does a
 * quote stand in the token's opening place — after any plain character it is
 * that plain character's own, and the token stays plain.
 */
function onlySpacesBefore(text: string, i: number): boolean {
  for (let k = i - 1; k >= 0; k--) {
    if (text[k] !== ' ' && text[k] !== '\t') return false;
  }
  return true;
}

/** The `name: value` split of one line: the part before the first field colon, and after it. */
function splitPair(content: string): { key: string; rest: string } | null {
  let quote: string | null = null;
  for (let i = 0; i < content.length; i++) {
    const ch = content[i]!;
    if (quote !== null) {
      if (quote === '"' && ch === '\\') { i++; continue; }
      if (ch === quote) {
        if (quote === "'" && content[i + 1] === "'") { i++; continue; }
        quote = null;
      }
      continue;
    }
    if ((ch === "'" || ch === '"') && onlySpacesBefore(content, i)) { quote = ch; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(content[i - 1]!))) return null;
    if (ch === ':' && (i + 1 === content.length || /\s/.test(content[i + 1]!)))
      return { key: content.slice(0, i), rest: content.slice(i + 1).trim() };
  }
  return null;
}

type Parsed<T> = { ok: true; value: T } | ManifestRefusal;

/**
 * A quoted scalar: single quotes with `''` for a quote, double quotes with the
 * usual escapes. What stands after the closing quote is refused rather than
 * silently dropped.
 */
function unquote(text: string, file: string, line: number): Parsed<unknown> {
  const quote = text[0] as string;
  let out = '';
  for (let i = 1; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === quote) {
      if (quote === "'" && text[i + 1] === "'") { out += "'"; i++; continue; }
      const rest = cutComment(text.slice(i + 1)).trim();
      if (rest !== '')
        return refusal(file, line, `the manifest ${file} holds "${rest}" after the quoted value on line ${line}: a quoted value ends the field`);
      return { ok: true, value: out };
    }
    if (quote === '"' && ch === '\\') {
      const next = text[i + 1];
      const escapes: Record<string, string> = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', '/': '/', '0': '\0' };
      if (next === 'u') {
        const hex = text.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex))
          return refusal(file, line, `the manifest ${file} holds an escape on line ${line} that is not \\uXXXX: only the usual escapes are written`);
        out += String.fromCharCode(parseInt(hex, 16));
        i += 5;
        continue;
      }
      if (next === undefined || !(next in escapes))
        return refusal(file, line, `the manifest ${file} holds the escape "\\${next ?? ''}" on line ${line}: only the usual escapes are written`);
      out += escapes[next]!;
      i++;
      continue;
    }
    out += ch;
  }
  return refusal(file, line, `the manifest ${file} opens a quote on line ${line} and never closes it: close it on the same line`);
}

/** The indicators this subset does not take, and what each is called. */
const INDICATORS: Record<string, string> = {
  '&': 'anchor',
  '*': 'alias',
  '!': 'tag',
  // A block scalar holds its value on the lines under it; a `?` key names
  // its field anywhere but "name: value"'s own place. Both are outside the
  // subset: a manifest reads the same to a person and to a tool, one value
  // per field, written plainly.
  '|': 'block scalar literal',
  '>': 'block scalar folded',
  '?': 'complex mapping key',
};

/**
 * What each refused indicator is called, and why the subset refuses it: an
 * anchor, an alias and a tag stand for data elsewhere; a block scalar holds
 * its value on many lines; a complex key names its field anywhere but at
 * "name: value"'s own place.
 */
const INDICATOR_WHY: Record<string, string> = {
  '&': 'an anchor, an alias and a tag are not part of the subset this reader takes',
  '*': 'an anchor, an alias and a tag are not part of the subset this reader takes',
  '!': 'an anchor, an alias and a tag are not part of the subset this reader takes',
  '|': 'a value is written plain or quoted on its own line',
  '>': 'a value is written plain or quoted on its own line',
  '?': 'a field is written "name: value", its key its own plain or quoted word',
};

/** A scalar: plain, quoted, and nothing else this subset takes. */
function parseScalar(text: string, file: string, line: number): Parsed<unknown> {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: true, value: null };
  const first = trimmed[0]!;
  if (INDICATORS[first] !== undefined)
    return refusal(file, line, `the manifest ${file} writes the ${INDICATORS[first]} "${trimmed}" on line ${line}: ${INDICATOR_WHY[first]}`);
  if (first === '{' || first === '[' || first === ']' || first === '}')
    return refusal(file, line, `the manifest ${file} writes the flow collection "${trimmed}" on line ${line}: fields are block mappings and block sequences of mappings, one per line`);
  if (first === "'" || first === '"') return unquote(trimmed, file, line);
  const plain = cutComment(trimmed).trim();
  // The words YAML reads as another value, in every spelling YAML reads them
  // in: `null`, `Null` and `~` are nothing, `true` and `True` are a truth.
  if (plain === '' || /^(null|~)$/i.test(plain)) return { ok: true, value: null };
  if (/^(true|false)$/i.test(plain)) return { ok: true, value: plain.toLowerCase() === 'true' };
  if (/:\s/.test(plain) || plain.endsWith(':'))
    return refusal(file, line, `the manifest ${file} holds "${plain}" on line ${line}: a value holding ": " is a mapping written on one line, and this reader takes a mapping one field per line`);
  if (/^[+-]?\d+$/.test(plain)) return { ok: true, value: Number(plain) };
  if (/^[+-]?(\d+\.\d*|\.\d+)([eE][+-]?\d+)?$/.test(plain)) return { ok: true, value: Number(plain) };
  return { ok: true, value: plain };
}

type ParsedBlock = { ok: true; value: unknown; i: number } | ManifestRefusal;

/** A field's name: a word, or a quoted one. An alias never stands in its place. */
function parseKey(text: string, file: string, line: number): Parsed<unknown> {
  const trimmed = text.trim();
  // Nothing stands here: the field's own name is missing. The plain path below
  // refuses it too, so this reader says it once, where it reads.
  const first = trimmed[0] as string | undefined;
  if (first === '*')
    return refusal(file, line, `the manifest ${file} stands the alias "${trimmed}" in a mapping key's place on line ${line}: a field is named by its own word, never by an alias`);
  if (first !== undefined && INDICATORS[first] !== undefined)
    return refusal(file, line, `the manifest ${file} writes the ${INDICATORS[first]} "${trimmed}" where a field's name goes, on line ${line}: a field is named by its own word`);
  if (first === '{' || first === '[')
    return refusal(file, line, `the manifest ${file} writes the flow collection "${trimmed}" where a field's name goes, on line ${line}: fields are block mappings, one per line`);
  if (first === "'" || first === '"') {
    const quoted = unquote(trimmed, file, line);
    if (!quoted.ok) return quoted;
    if (typeof quoted.value !== 'string' || quoted.value === '')
      return refusal(file, line, `the manifest ${file} holds ${shown(quoted.value)} where a field's name goes, on line ${line}: a field is named by a word`);
    return { ok: true, value: quoted.value };
  }
  const plain = cutComment(trimmed).trim();
  if (plain === '')
    return refusal(file, line, `the manifest ${file} writes a field with no name on line ${line}: a field is written "name: value"`);
  return { ok: true, value: plain };
}

type Token = { indent: number; content: string; line: number };

/** A block mapping at one indentation, its fields in the order they were written. */
function parseMapping(tokens: Token[], i: number, indent: number, file: string): ParsedBlock {
  // Without a prototype: a manifest naming `__proto__` writes a field like
  // any other, and reading it never reaches an inherited `schemaVersion` or
  // `id` — an identity a manifest cannot hold is one it must not be read as.
  const value: Record<string, unknown> = Object.create(null);
  const positions = new Map<string, number>();
  while (i < tokens.length && tokens[i]!.indent === indent && !isItemLine(tokens[i]!.content)) {
    const token = tokens[i]!;
    const pair = splitPair(token.content);
    if (pair === null)
      return refusal(file, token.line, `the manifest ${file} holds line ${token.line}, which is neither a field "name: value" nor a list item "- ...": a manifest is a block mapping of fields`);
    const key = parseKey(pair.key, file, token.line);
    if (!key.ok) return key;
    const keyWord = key.value as string;
    if (positions.has(keyWord))
      return refusal(file, token.line, `the manifest ${file} names "${keyWord}" twice, again on line ${token.line}: each field is given once`);
    positions.set(keyWord, token.line);
    // `field: # a comment` is a field with no value on its line: what stands
    // indented under it is its block, and the comment is not the value.
    if (cutComment(pair.rest).trim() === '') {
      if (i + 1 < tokens.length && tokens[i + 1]!.indent > indent) {
        const sub = parseBlock(tokens, i + 1, tokens[i + 1]!.indent, file);
        if (!sub.ok) return sub;
        value[keyWord] = sub.value;
        i = sub.i;
      } else {
        value[keyWord] = null;
        i++;
      }
      continue;
    }
    const scalar = parseScalar(pair.rest, file, token.line);
    if (!scalar.ok) return scalar;
    value[keyWord] = scalar.value;
    i++;
    if (i < tokens.length && tokens[i]!.indent > indent)
      return refusal(file, tokens[i]!.line, `the manifest ${file} indents line ${tokens[i]!.line} under "${keyWord}", which already holds ${shown(scalar.value)}: a field holds one value`);
  }
  LINES.set(value, positions);
  return { ok: true, value, i };
}

/** A block sequence at one indentation: scalars, or mappings starting on the dash's own line. */
function parseSequence(tokens: Token[], i: number, indent: number, file: string): ParsedBlock {
  const items: unknown[] = [];
  const lines: number[] = [];
  while (i < tokens.length && tokens[i]!.indent === indent && isItemLine(tokens[i]!.content)) {
    const token = tokens[i]!;
    // What follows the dash, every one of its own spaces and tabs taken off:
    // those spaces are the item's own deeper indentation, the column the
    // item's first word stands at — `-   name: api` writes its fields under
    // that same column, and the item's block reads from there.
    const afterDash = token.content.slice(1);
    const itemIndent = indent + 1 + (afterDash.length - afterDash.replace(/^[ \t]*/, '').length);
    const onDash = afterDash.replace(/^[ \t]*/, '');
    const visible = cutComment(onDash).trim();
    if (visible === '') {
      // A bare dash, or one whose line carries only a comment: the item is
      // what stands indented under it, or nothing.
      if (i + 1 < tokens.length && tokens[i + 1]!.indent > indent) {
        const sub = parseBlock(tokens, i + 1, tokens[i + 1]!.indent, file);
        if (!sub.ok) return sub;
        items.push(sub.value);
        i = sub.i;
      } else {
        items.push(null);
        i++;
      }
    } else {
      const sub: Token[] = [{ indent: itemIndent, content: onDash, line: token.line }];
      let j = i + 1;
      while (j < tokens.length && tokens[j]!.indent > indent) { sub.push(tokens[j]!); j++; }
      const parsed = parseBlock(sub, 0, itemIndent, file);
      if (!parsed.ok) return parsed;
      if (parsed.i < sub.length)
        return refusal(file, sub[parsed.i]!.line, `the manifest ${file} indents line ${sub[parsed.i]!.line} under an item that already holds a value: a list item holds one value`);
      items.push(parsed.value);
      i = j;
    }
    lines.push(token.line);
  }
  LINES.set(items, lines);
  return { ok: true, value: items, i };
}

/** One block at one indentation: a mapping, a sequence, or a lone scalar. */
function parseBlock(tokens: Token[], i: number, indent: number, file: string): ParsedBlock {
  if (isItemLine(tokens[i]!.content)) return parseSequence(tokens, i, indent, file);
  if (splitPair(tokens[i]!.content) !== null) return parseMapping(tokens, i, indent, file);
  const scalar = parseScalar(tokens[i]!.content, file, tokens[i]!.line);
  if (!scalar.ok) return scalar;
  return { ok: true, value: scalar.value, i: i + 1 };
}

/**
 * A whole manifest's text, read as the subset above: the value, or the first
 * refusal with the line it stands on. The entry the reader and the writing
 * helpers share, exported for the contract's check command and the tests.
 */
export function parseManifest(text: string, file: string): { ok: true; value: unknown } | ManifestRefusal {
  const read = readLines(text, file);
  if (!read.ok) return read;
  const tokens = read.tokens;
  if (!tokens.length)
    return refusal(file, 1, `the manifest ${file} is empty: a product is recognised by its schemaVersion, its id and its name`);
  if (tokens[0]!.indent !== 0)
    return refusal(file, tokens[0]!.line, `the manifest ${file} indents its first line by ${tokens[0]!.indent} spaces: a manifest starts at the left margin`);
  const parsed = parseBlock(tokens, 0, 0, file);
  if (!parsed.ok) return parsed;
  if (parsed.i < tokens.length)
    return refusal(file, tokens[parsed.i]!.line, `the manifest ${file} holds line ${tokens[parsed.i]!.line} at a place of its own: a field holds one value, and a value's lines are indented under it`);
  return { ok: true, value: parsed.value };
}

/** A folder name a code repository may take: one path segment, and nothing that moves. */
function isFolderName(name: unknown): name is string {
  return typeof name === 'string' && name !== '' && name === name.trim()
    && name !== '.' && name !== '..' && !/[/\\\u0000-\u001f]/.test(name);
}

/** The exact manifest text, kept by lifecycle edits for byte-for-byte rollback. */
export function readManifestText(productFolder: string): string {
  return withSpanSync('fs.read', { 'file.path': join(productFolder, MANIFEST_FILE) }, (span) => { const answer = readFileSync(join(productFolder, MANIFEST_FILE), 'utf8'); span.setAttribute('file.bytes', Buffer.byteLength(answer)); return answer; });
}

/** The declaration line of an already-known repository, for a lifecycle refusal. */
export function repositoryDeclarationLine(productFolder: string, index: number): number {
  const parsed = parseManifest(readManifestText(productFolder), join(productFolder, MANIFEST_FILE));
  const value = parsed.ok ? parsed.value : {};
  const items = value !== null && typeof value === 'object' && Array.isArray((value as Record<string, unknown>).repos)
    ? (value as Record<string, unknown>).repos as unknown[] : [];
  return items[index] === undefined ? lineOf(value, 'repos') : lineOf(items[index], 'name');
}

// ---- a product, read from its manifest -------------------------------------

/**
 * Reads one product folder's manifest. Refused — never defaulted, never
 * logged — when the folder holds no manifest, the manifest cannot be read or
 * is not the subset above, names no schema version this madarch knows, names
 * no `id`, or names a `skills` or `repos` field this madarch cannot use. A
 * field this madarch does not know is ignored: a manifest grows by fields
 * added beside the three.
 *
 * The product it returns carries where it was read (the folder's full path),
 * the three fields that are never renamed, and the fields a caller needs to
 * work with the code repositories: `skills` and `repos`.
 */
export interface ProductEntity {
  readonly kind: string;
  readonly key: Record<string, unknown>;
  readonly values: Record<string, unknown>;
  readonly evidence: unknown[];
}

/** The shape of a kind the reader needs: its name, its key fields and where its entities come from. */
export interface ProductHomeKind { readonly name: string; readonly key?: readonly string[]; readonly title?: string; readonly source: string; readonly fields?: readonly { readonly name: string }[] }
/** What the reader needs of a product's manifest: the kind its home page opens. */
export interface KindManifestLike { readonly home?: ProductHomeKind }

/** Identity of a graph product uses the display name only for its name key. */
export function productEntityKey(product: Pick<ProductIdentity, 'id' | 'name'>, kind: Pick<ProductHomeKind, 'key' | 'title'>): Record<string, string> {
  const named = new Set([kind.title ?? 'label', 'name']);
  return Object.fromEntries((kind.key ?? []).map(field => [field, named.has(field) ? product.name : product.id]));
}

/**
 * The product entity's identity, stated from the product's manifest: the home opens on the product itself, not on an
 * empty graph. It states the name alone. The description and every other value belong to the graph, written by an agent
 * or a person; the engine reads no README or vision text into them.
 */
export function productEntityOf(product: ProductLocation, manifest: KindManifestLike, commit: string | undefined): ProductEntity | undefined {
  const kind = manifest.home;
  if (kind === undefined || kind.source !== 'graph') return undefined;
  const { name, folder } = product;
  if (name === '') return undefined;
  // The key is the product's stable identity: a kind keyed by its name takes the manifest's name, and any other key
  // field (an older declaration's slug) takes the product's id, which never changes.
  const key = productEntityKey(product, kind);
  const declared = new Set(kind.fields?.map((field) => field.name));
  // The start states the name only. The description and the page fields belong to the graph: an agent or a person writes
  // them, and an absent opinion reads as not written rather than as an empty one the start would impose. The field the
  // name goes into is the kind's own title attribute (`title: name` in its declaration), not an engine-fixed name.
  const title = kind.title;
  const keyed = new Set(kind.key ?? []);
  // A key field is the identity and never an opinion: the product keyed by its name is stated by that key alone.
  const titled = [title, 'title', 'name'].find((field): field is string => field !== undefined && declared.has(field) && !keyed.has(field));
  const values = titled === undefined ? {} : { [titled]: name };
  return { kind: kind.name, key, values, evidence: [{ repository: folder, path: '.', lineStart: 1, lineEnd: 1, ...(commit === undefined ? {} : { commit }) }] };
}

function workspaceText(productFolder: string): { ok: true; text: string } | ManifestRefusal {
  const folder = resolve(productFolder);
  const manifestFile = join(folder, MANIFEST_FILE);

  let text: string;
  try {
    text = readManifestText(folder);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'ENOENT')
      return refusal(manifestFile, 1, `the folder ${folder} holds no ${MANIFEST_FILE}: a product is recognised by its manifest`);
    // The reason says what the machine answered, never where on it the product stands: a diagnostic prints that path
    // beside the reason once, and it is the product-relative one (madarch-64o5.197).
    return refusal(manifestFile, 1, `the manifest ${MANIFEST_FILE} could not be read: ${code ?? (error as Error).message}`);
  }

  return { ok: true, text };
}

function productLocationFrom(productFolder: string, text: string): { ok: true; product: ProductLocation; fields: Record<string, unknown>; manifestFile: string } | ManifestRefusal {
  const folder = resolve(productFolder);
  const manifestFile = join(folder, MANIFEST_FILE);
  // The manifest names itself by its place in the product folder; the refusal's file stays the machine's path.
  const parsed = parseManifest(text, MANIFEST_FILE);
  if (!parsed.ok) return { ...parsed, file: manifestFile };
  const record = parsed.value;
  if (record === null || typeof record !== 'object' || Array.isArray(record))
    return refusal(manifestFile, 1, `the manifest ${MANIFEST_FILE} holds ${shown(record)}: a manifest is a mapping of fields, and this is not one`);
  const fields = record as Record<string, unknown>;

  if (!('schemaVersion' in fields))
    return refusal(manifestFile, 1, `the manifest ${MANIFEST_FILE} names no "schemaVersion": a product knows version ${PRODUCT_SCHEMA_VERSION}`);
  if (typeof fields.schemaVersion !== 'number' || fields.schemaVersion !== PRODUCT_SCHEMA_VERSION)
    return refusal(manifestFile, lineOf(fields, 'schemaVersion'), `the manifest ${MANIFEST_FILE} holds ${shown(fields.schemaVersion)} at "schemaVersion": not a schema version this program knows; it writes ${PRODUCT_SCHEMA_VERSION}`);

  if (!('id' in fields))
    return refusal(manifestFile, 1, `the manifest ${MANIFEST_FILE} names no "id": a product is identified by the id it was given at creation`);
  if (typeof fields.id !== 'string' || fields.id.trim() === '')
    return refusal(manifestFile, lineOf(fields, 'id'), `the manifest ${MANIFEST_FILE} holds ${shown(fields.id)} at "id": a product is identified by the id it was given at creation, and it is a word`);

  let name: string;
  if (fields.name === undefined || fields.name === '') name = basename(folder.replace(/[/\\]+$/, ''));
  else if (typeof fields.name === 'string') name = fields.name;
  else return refusal(manifestFile, lineOf(fields, 'name'), `the manifest ${MANIFEST_FILE} holds ${shown(fields.name)} at "name": not a name, which is a word`);

  return { ok: true, product: { folder, id: fields.id, name }, fields, manifestFile };
}

/** Identify the checkout and its store without interpreting repository declarations. */
export function readProductLocation(productFolder: string): { ok: true; product: ProductLocation } | ManifestRefusal {
  const text = workspaceText(productFolder);
  if (!text.ok) return text;
  const read = productLocationFrom(productFolder, text.text);
  return read.ok ? { ok: true, product: read.product } : read;
}

export function readProduct(productFolder: string): ProductRead {
  const text = workspaceText(productFolder);
  return text.ok ? productFromManifestText(productFolder, text.text) : text;
}

export function productFromManifestText(productFolder: string, text: string): ProductRead {
  const read = productLocationFrom(productFolder, text);
  if (!read.ok) return read;
  const { product, fields, manifestFile } = read;
  const skills = fields.skills;
  if (skills !== undefined && skills !== null) {
    if (typeof skills !== 'object' || Array.isArray(skills))
      return refusal(manifestFile, lineOf(fields, 'skills'), `the manifest ${MANIFEST_FILE} holds ${shown(skills)} at "skills": the set pinned here is written as "shady2k: <version>", one line per set`);
    for (const [set, version] of Object.entries(skills as Record<string, unknown>)) {
      if (typeof version !== 'string' || version.trim() === '')
        return refusal(manifestFile, lineOf(skills, set), `the manifest ${MANIFEST_FILE} holds ${shown(version)} at "skills", beside "${set}": the version of the set pinned here, as a word`);
    }
  }

  const repos: ProductRepo[] = [];
  const declared = fields.repos;
  if (declared !== undefined && declared !== null) {
    if (!Array.isArray(declared))
      return refusal(manifestFile, lineOf(fields, 'repos'), `the manifest ${MANIFEST_FILE} holds ${shown(declared)} at "repos": the code repositories are a list, each item "name:", "url:" and an optional "branch:"`);
    const taken = new Set<string>();
    for (let i = 0; i < declared.length; i++) {
      const entry = declared[i] as unknown;
      const at = lineOfIndex(declared, i);
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry))
        return refusal(manifestFile, at, `the manifest ${MANIFEST_FILE} holds ${shown(entry)} at "repos", on line ${at}: a code repository is written as "name:", "url:" and an optional "branch:"`);
      const item = entry as Record<string, unknown>;
      // A field an item leaves out is reported on the item's own line: the
      // line the reader knows is the one the item starts on.
      const atName = item.name === undefined ? at : lineOf(item, 'name');
      const atUrl = item.url === undefined ? at : lineOf(item, 'url');
      const atBranch = item.branch === undefined ? at : lineOf(item, 'branch');
      if (!isFolderName(item.name))
        return refusal(manifestFile, atName, `the manifest ${MANIFEST_FILE} holds ${shown(item.name)} at "repos", beside "name": a code repository is named by the folder it is cloned into, and that name is one path segment`);
      const repoName = item.name as string;
      if (taken.has(repoName))
        return refusal(manifestFile, atName, `the manifest ${MANIFEST_FILE} names the code repository "${repoName}" twice, on line ${atName}: each repository is declared once, and clones into its own folder`);
      taken.add(repoName);
      if (item.url === undefined && item.linked !== true)
        return refusal(manifestFile, atUrl, `the manifest ${MANIFEST_FILE} holds nothing at \"repos\", beside \"url\": a code repository is cloned from the url it declares`);
      if (item.url !== undefined && (typeof item.url !== 'string' || item.url.trim() === ''))
        return refusal(manifestFile, atUrl, `the manifest ${MANIFEST_FILE} holds ${shown(item.url)} at "repos", beside "url": a code repository url is either absent or non-empty`);
      if (item.branch !== undefined && item.branch !== null && (typeof item.branch !== 'string' || item.branch.trim() === ''))
        return refusal(manifestFile, atBranch, `the manifest ${MANIFEST_FILE} holds ${shown(item.branch)} at "repos", beside "branch": the branch a clone is taken from, as a word`);
      repos.push({ name: repoName, ...(typeof item.url === 'string' ? { url: item.url } : {}), ...(item.linked === true ? { linked: true } : {}), ...(item.moved === true ? { moved: true } : {}), branch: typeof item.branch === 'string' ? item.branch : undefined });
    }
  }

  return {
    ok: true,
    product: {
      ...product,
      schemaVersion: PRODUCT_SCHEMA_VERSION,
      skills: (skills === undefined || skills === null ? {} : skills) as ProductSkills,
      repos,
    },
  };
}

// ---- the manifest's written side: the changes madarch's commands make ------

/**
 * A word as YAML reads it back: plain where the plain spelling reads back as
 * that same word, quoted where it does not — `123`, `true` and `null` are
 * other YAML values, and a word with a space at its edge, a `:`, a `#` or a
 * leading indicator is not a plain scalar at all. A name written into a
 * manifest is a name the reader must give back, whatever it is called.
 */
export const yamlWord = (word: string): string => (/^[A-Za-z_][A-Za-z0-9 ._+-]*$/.test(word) && !/^(true|false|null)$/i.test(word)
  ? word
  : `'${word.replace(/'/g, "''")}'`);

/**
 * A url or a branch as the manifest writes it: plain where the reader gives
 * that same text back, quoted where it does not. The reader decides, and no
 * second rule is written beside it: a url a person reads stays unquoted — it
 * holds ":" and "/", which a plain scalar takes — and one the reader would
 * give back as a number, a truth, nothing, a mapping or a comment is quoted,
 * so what is written is what is read. A relative path a repository sits at
 * can be such a value: `.5` is the number `0.5` to a YAML reader.
 *
 * A value holding a character one line cannot carry — a newline, a tab, a
 * carriage return — is written double-quoted with the escapes the reader
 * understands, since a quoted scalar is one line and an escape is how YAML
 * writes such a character inside one. A name is not written this way: it is a
 * word by its own refusal, so `yamlWord` writes it.
 */
export function yamlText(value: string): string {
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    const escaped = value.replace(/[\u0000-\u001f\u007f"\\]/g, (ch) => {
      const named: Record<string, string> = { '"': '\\"', '\\': '\\\\', '\n': '\\n', '\t': '\\t', '\r': '\\r' };
      return named[ch] ?? `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
    });
    return `"${escaped}"`;
  }
  const read = parseScalar(value, '', 1);
  const plain = read.ok && typeof read.value === 'string' && read.value === value && value.trim() === value;
  return plain ? value : `'${value.replace(/'/g, "''")}'`;
}

/**
 * The word a field's key spells, however it spells it: bare, single- or
 * double-quoted, with the escapes a double-quoted scalar takes. A key written
 * `"n\u0061me"` names `name`, and the field it names is that one — a rename
 * that matched the text of a key would leave the product's own field alone and
 * write a second one beside it.
 */
export function decodedKeyWord(key: string): string | null {
  const trimmed = key.trim();
  if (trimmed === '') return null;
  if (trimmed[0] === "'" || trimmed[0] === '"') {
    const read = unquote(trimmed, '', 1);
    return read.ok && typeof read.value === 'string' ? read.value : null;
  }
  return cutComment(trimmed).trim();
}

/** The lines of one `repos` item, at the indentation the block's items use: the first field on the item's own line, the others indented under it. The caller ends each line the way the file ends its own. */
function repoItemLines(repo: { name: string; url?: string; linked?: boolean; moved?: boolean; branch?: string }, indent: number): string[] {
  const field = (name: string, value: string): string => `${' '.repeat(indent + 2)}${name}: ${value}`;
  const lines = [`${' '.repeat(indent)}- name: ${yamlWord(repo.name)}`];
  if (repo.url !== undefined) lines.push(field('url', yamlText(repo.url)));
  if (repo.linked === true) lines.push(field('linked', 'true'));
  if (repo.moved === true) lines.push(field('moved', 'true'));
  if (repo.branch !== undefined) lines.push(field('branch', yamlText(repo.branch)));
  return lines;
}

/**
 * The manifest's text with its `name` field written as the product's new
 * name, every other byte kept. The field is found by its own name, however
 * the manifest spells the key — bare, single- or double-quoted — and only
 * the value is replaced: a comment standing on that line stays where the
 * person wrote it.
 */
export function manifestNamed(text: string, name: string): string {
  const lines = text.split('\n');
  let written = false;
  const out = lines.map((line) => {
    if (written) return line;
    const cr = line.endsWith('\r') ? '\r' : '';
    const bare = cr === '' ? line : line.slice(0, -1);
    const lead = bare.match(/^[ \t]*/)![0];
    // Only the product's own field, which stands at the left margin: a
    // `name` inside `repos:` or inside any other field belongs to that field,
    // and renaming the product must never reach it.
    if (lead !== '') return line;
    const pair = splitPair(bare);
    if (pair === null || decodedKeyWord(pair.key) !== 'name') return line;
    written = true;
    // Everything else on the line stays as it was written: the key's own
    // spelling, the spacing after the colon, a comment at its end, and a
    // carriage return where the manifest has one.
    const after = bare.slice(pair.key.length + 1);
    const gap = after.match(/^[ \t]*/)![0];
    const rest = after.slice(gap.length);
    // The comment starts at its own `#`: the spaces before it were written by
    // someone, and they stay where they are.
    const comment = rest.slice(cutComment(rest).replace(/\s+$/, '').length);
    return `${pair.key}:${gap}${yamlWord(name)}${comment}${cr}`;
  });
  if (!written) {
    if (out[out.length - 1] === '') out.splice(out.length - 1, 0, `name: ${yamlWord(name)}`);
    else out.push(`name: ${yamlWord(name)}`);
  }
  return out.join('\n');
}

/**
 * The manifest's text with one code repository appended to `repos`, every
 * other byte kept: the field is found by its own name, however the manifest
 * spells the key, only where it stands at the left margin, so a `repos` of
 * another field is never reached. The item is written at the end of the
 * sequence with the indentation the sequence's own items use, and every line
 * the file already holds — a comment, a blank line, the spacing someone
 * wrote, and the line ending it ends with — stays exactly as it was.
 *
 * Three readings of `repos` the reader accepts are answered for here. A line
 * that is a comment only belongs to the block it stands among, whichever
 * indentation it is written at, since the reader drops it: it never ends the
 * sequence, so an item never lands in the middle of another one. A field
 * whose value is written (`repos: null`, `repos: ~`) holds no list, and its
 * value is taken off the line — the key's own spelling and the comment after
 * it kept — before the items are written under it. A manifest naming no
 * `repos` at all gains the block at its end.
 */
export function manifestWithRepo(text: string, repo: { name: string; url?: string; linked?: boolean; moved?: boolean; branch?: string }): string {
  // The lines are split on "\n" the way `manifestNamed` does, so a carriage
  // return a line ends with is the line's own last character: every line this
  // function inserts ends with the carriage return the file's lines do.
  const cr = text.includes('\r\n') ? '\r' : '';
  const lines = text.split('\n');
  const bare = (line: string): string => (line.endsWith('\r') ? line.slice(0, -1) : line);

  let at = -1;
  for (let i = 0; i < lines.length && at === -1; i++) {
    const body = bare(lines[i]!);
    if (body.match(/^[ \t]*/)![0] !== '') continue;
    const pair = splitPair(body);
    if (pair !== null && decodedKeyWord(pair.key) === 'repos') at = i;
  }
  if (at === -1) {
    const block = ['repos:', ...repoItemLines(repo, 2)].map((line) => `${line}${cr}`);
    // The blank element a manifest ending in a newline leaves behind is where
    // the block goes: the file keeps the ending it had.
    const end = lines.length > 0 && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
    lines.splice(end, 0, ...block);
    return lines.join('\n');
  }

  // The block runs to the last line indented under the field; a blank line
  // and a comment-only line belong to it — the reader drops both — and a
  // field written back at the left margin ends it.
  let indent: number | null = null;
  let last = at;
  for (let i = at + 1; i < lines.length; i++) {
    const body = bare(lines[i]!);
    const lead = body.match(/^[ \t]*/)![0].length;
    const content = body.slice(lead);
    if (body.trim() === '' || content.startsWith('#')) continue;
    if (lead === 0) break;
    last = i;
    if (indent === null && /^-(\s|$)/.test(content)) indent = lead;
  }

  // A value written on the field's own line is no list: it is taken off the
  // line, the key's spelling, the spacing after it and the comment kept, and
  // the items are written under it.
  const pair = splitPair(bare(lines[at]!))!;
  const after = bare(lines[at]!).slice(pair.key.length + 1);
  const gap = after.match(/^[ \t]*/)![0];
  const rest = after.slice(gap.length);
  const written = cutComment(rest).trim();
  if (written !== '') {
    // The comment stays, one space after the colon: the value that stood
    // between them is the field this command is writing.
    const comment = rest.slice(cutComment(rest).replace(/\s+$/, '').length).trim();
    const ending = lines[at]!.endsWith('\r') ? '\r' : '';
    lines[at] = `${pair.key}:${comment === '' ? '' : ` ${comment}`}${ending}`;
  }

  const item = repoItemLines(repo, indent === null ? 2 : indent).map((line) => `${line}${cr}`);
  lines.splice(last + 1, 0, ...item);
  return lines.join('\n');
}

// ---- the catalogue a product already had -------------------------------------

/** What one run of `madarch catalogue update` did: the facts it prints, the errors it names, and how it ended. */
export interface CatalogueUpdateResult {
  readonly prints: readonly string[];
  readonly errors: readonly string[];
  /** 0 done, 2 refused, 1 failed. */
  readonly exit: 0 | 1 | 2;
}

/** Exact SHA-256 digests of shipped kind files eligible for replacement, by starter asset path. */
const starterKindPredecessors: Readonly<Record<string, readonly string[]>> = {
  'requirements/statement/use-case-step.yaml': [
    'b17ad987216db2ee6ce84afe386f21714eb0cf3a6d9c088d09a98c5d9a0f3062', // before the local concept id
    '0239aac47066355ce03f05289d06f7bc6dd17c0cee513be98ff4dbdf7bf4a894', // practice id and doc.use-case parent
    '86016fdac1fc00c0493d797daad7c6ba43b93793f30cf08dfa606f490fa3be16', // immediately before #673
  ],
  'work/planning/epic.yaml': [
    '200f2995cbbb271667d01a7d972854a0ac509a109c63f7b6801b545bea5b6817', // Dec 5 starter (46c7d3a9c)
  ],
  'work/planning/feature.yaml': [
    '38fe87ff8b2d7ef98f11160d56823f6ebe6891576f6dfb19bcb8936a85f2af3b', // Dec 5 starter (46c7d3a9c)
  ],
  'work/planning/milestone.yaml': [
    '96168e40ee3c514cd62e4e608c307c4774e67fef0fd6c8f2bf282444ab8e3a2b', // Dec 5 starter (46c7d3a9c)
    '35e8e5806f40445b63e4c33ac243d973751a2406a911c8f70809ae0c39fd29fa', // local.milestone before origin and labels
    '949ba1e3973cabc71d3c3976797c9f0c9c5e04511686d30987010671f1f681b0', // after origin, before field labels
  ],
  'work/planning/stage.yaml': [
    '62cf43afaf7468d57ee759b67d9a288b40fd73c48b7ecbcf3f714d0765890170', // Dec 5 starter (46c7d3a9c)
  ],
};

/** Planning and requirement starter kinds that gained `origin: person`; their legacy bytes are the current file without that line. */
const ORIGIN_PERSON_STARTER_KINDS: ReadonlySet<string> = new Set([
  'requirements/change/change-request.yaml',
  'requirements/change/impact-analysis.yaml',
  'requirements/change/requirement-baseline.yaml',
  'requirements/change/requirement-change.yaml',
  'requirements/document/requirements-specification.yaml',
  'requirements/quality/architecturally-significant-requirement.yaml',
  'requirements/quality/assurance-argument.yaml',
  'requirements/quality/assurance-case.yaml',
  'requirements/quality/assurance-claim.yaml',
  'requirements/quality/quality-characteristic.yaml',
  'requirements/quality/quality-scenario.yaml',
  'requirements/statement/acceptance-criterion.yaml',
  'requirements/statement/user-story.yaml',
  'work/planning/epic.yaml',
  'work/planning/feature.yaml',
  'work/planning/milestone.yaml',
  'work/planning/stage.yaml',
]);

/** Digests of legacy starter declarations of the kinds that gained `origin: person`. */
function legacyOriginPredecessors(asset: string): readonly string[] {
  if (!ORIGIN_PERSON_STARTER_KINDS.has(asset)) return [];
  const current = CATALOG_FILES[asset];
  if (current === undefined || !current.includes('origin: person\n')) return [];
  return [createHash('sha256').update(current.replace('origin: person\n', '')).digest('hex')];
}

interface PendingStarterKindUpdate {
  readonly path: string;
  readonly current: string;
  readonly held: Buffer | undefined;
  readonly mode: number;
}

/** Collects every relation name referenced in `relation-constraints` across starter kind sources. */
function referencedKindRelations(sources: readonly string[]): readonly string[] {
  const relations = new Set<string>();
  for (const source of sources) {
    const parsed = parseDocument(source);
    for (const direction of ['out', 'in'] as const) {
      const list = parsed.getIn(['relation-constraints', direction], true);
      if (!isSeq(list)) continue;
      for (const item of list.items) {
        const value = isScalar(item) ? String(item.value) : typeof item === 'string' ? item : '';
        if (value !== '') relations.add(value);
      }
    }
  }
  return [...relations].sort(byCodePoint);
}

const PROTECTED_KIND_NAMES: ReadonlySet<string> = new Set(
  withAssertionContract(MANIFEST_CONTRACT).vertex.map(kind => kind.name),
);

/** Resolves all kind names declared in `madarch/kinds` or provided by the engine contract. */
function declaredProductKinds(folder: string, additions: readonly string[] = []): ReadonlySet<string> {
  const kinds = new Set<string>(PROTECTED_KIND_NAMES);
  for (const path of [...workingTreeFiles(folder).filesBelow('madarch/kinds'), ...additions]) {
    const declaration = kindDeclarationAtPath(path);
    if (declaration !== undefined) kinds.add(declaration.name);
  }
  return kinds;
}

/** Treats an omitted key or YAML null (`Scalar { value: null }`) uniformly as unpopulated. */
function isEmptyYamlNode(node: unknown): boolean {
  return node === undefined || node === null || (isScalar(node) && node.value === null);
}

function hasMapRoot(document: Document): boolean {
  return isEmptyYamlNode(document.contents) || isMap(document.contents);
}

function ensureMapRoot(document: Document): void {
  if (!isMap(document.contents)) document.contents = new YAMLMap();
}

/** Clones a starter edge entry and drops endpoint kinds absent from the target product. */
function filterStarterEdge(document: Document, source: YAMLMap, productKinds: ReadonlySet<string>): YAMLMap | undefined {
  const candidate = starterNode(document, source);
  if (!isMap(candidate)) return undefined;
  for (const direction of ['from', 'to'] as const) {
    const endpoints = candidate.get(direction, true);
    if (!isSeq(endpoints)) return undefined;
    const kept = endpoints.items.filter(item => {
      const value = isScalar(item) ? String(item.value) : String(item);
      return value === 'any' || productKinds.has(value);
    });
    if (kept.length === 0) return undefined;
    endpoints.items = kept;
  }
  return candidate;
}

/** Inspects all registered starter kinds on disk and queues exact predecessor matches for update. */
function inspectStarterKinds(folder: string): {
  readonly assets: readonly string[];
  readonly updates: PendingStarterKindUpdate[];
  readonly activeSources: string[];
  readonly prints: string[];
  readonly errors: string[];
} {
  const updates: PendingStarterKindUpdate[] = [];
  const activeSources: string[] = [];
  const prints: string[] = [];
  const errors: string[] = [];
  const kinds = [...new Set([
    ...Object.keys(starterKindPredecessors),
    ...Object.keys(CATALOG_FILES).filter(asset => legacyOriginPredecessors(asset).length > 0),
  ])].sort(byCodePoint);

  for (const asset of kinds) {
    const predecessors = [...(starterKindPredecessors[asset] ?? []), ...legacyOriginPredecessors(asset)];
    const path = join(folder, 'madarch/kinds', asset);
    const entryAtPath = () => withSpanSync('fs.stat', { 'file.path': path }, () => lstatSync(path, { throwIfNoEntry: false }));
    const ownDirectory = () => realpathSync(dirname(path)) === dirname(path);
    const read = () => withSpanSync('fs.read', { 'file.path': path }, (span) => {
      const bytes = readFileSync(path);
      span.setAttribute('file.bytes', bytes.length);
      return bytes;
    });
    try {
      const current = CATALOG_FILES[asset];
      if (current === undefined) throw new Error(`the build has no starter declaration for ${asset}`);
      const entry = entryAtPath();
      if (entry === undefined) continue;
      if (!entry.isFile() || !ownDirectory()) {
        prints.push(`${path}:1: skipped catalogue update: declaration or its directory is linked or is not a regular file`);
        continue;
      }
      const held = read();
      if (held.equals(Buffer.from(current))) {
        activeSources.push(current);
        continue;
      }
      if (!predecessors.includes(createHash('sha256').update(held).digest('hex'))) {
        prints.push(`${path}:1: skipped catalogue update: declaration differs from known starter versions`);
        continue;
      }
      updates.push({ path, current, held, mode: entry.mode & 0o777 });
      activeSources.push(current);
    } catch (error) {
      errors.push(`${path}:1: could not update the starter declaration: ${(error as Error).message}`);
    }
  }
  return { assets: kinds, updates, activeSources, prints, errors };
}

/** The tracked starter declarations whose files currently hold the shipped starter bytes. */
function currentStarterSources(folder: string, assets: readonly string[]): string[] {
  const sources: string[] = [];
  for (const asset of assets) {
    const current = CATALOG_FILES[asset];
    if (current === undefined) continue;
    const path = join(folder, 'madarch/kinds', asset);
    try {
      const entry = withSpanSync('fs.stat', { 'file.path': path }, () => lstatSync(path, { throwIfNoEntry: false }));
      if (entry?.isFile() !== true) continue;
      const held = withSpanSync('fs.read', { 'file.path': path }, (span) => {
        const bytes = readFileSync(path);
        span.setAttribute('file.bytes', bytes.length);
        return bytes;
      });
      if (held.equals(Buffer.from(current))) sources.push(current);
    } catch { /* A declaration that cannot be read is not an active starter source. */ }
  }
  return sources;
}

/**
 * Reconciles missing starter `catalog.relations` and `edges` entries into `document` in memory without touching
 * user-declared entries, unrelated rules, or the concept-id registry (safe under `--kinds-only`).
 */
function prepareKindDependencies(
  folder: string,
  catalogPath: string,
  document: Document,
  starterCatalogue: string,
  referencedRelations: readonly string[],
  additions: readonly string[] = [],
): { readonly prints: string[]; readonly errors: string[]; readonly blocked: boolean; readonly changed: boolean } {
  if (referencedRelations.length === 0) return { prints: [], errors: [], blocked: false, changed: false };
  try {
    const starter = parseDocument(starterCatalogue);
    const starterRelations = new Map<string, Node>();
    const rawStarterRelations = starter.getIn(['catalog', 'relations'], true);
    if (isMap(rawStarterRelations)) {
      for (const item of rawStarterRelations.items) {
        if (item.value !== null && item.value !== undefined) starterRelations.set(String(item.key), item.value as Node);
      }
    }
    const starterEdges: YAMLMap[] = [];
    const rawStarterEdges = starter.get('edges', true);
    if (isSeq(rawStarterEdges)) {
      for (const item of rawStarterEdges.items) {
        if (isMap(item) && typeof item.get('name') === 'string') starterEdges.push(item);
      }
    }

    const referencedSet = new Set(referencedRelations);
    const rootOk = hasMapRoot(document);
    const catalogSection = rootOk && isMap(document.contents) ? document.get('catalog', true) : undefined;
    const canWriteCatalog = rootOk && (isEmptyYamlNode(catalogSection) || isMap(catalogSection));
    const existingRelations = isMap(catalogSection) ? catalogSection.get('relations', true) : undefined;
    const canWriteRelations = canWriteCatalog && (isEmptyYamlNode(existingRelations) || isMap(existingRelations));
    const heldRelations = isMap(existingRelations)
      ? new Set(existingRelations.items.map(item => String(item.key)))
      : new Set<string>();
    const neededRelations = referencedRelations.filter(name => starterRelations.has(name));
    const missingRelations = canWriteRelations
      ? neededRelations.filter(name => !heldRelations.has(name))
      : neededRelations;
    if (!canWriteRelations && missingRelations.length > 0) {
      return {
        prints: [`${catalogPath}:1: skipped catalogue update: catalog or catalog.relations is not a YAML mapping`],
        errors: [],
        blocked: true,
        changed: false,
      };
    }

    const existingEdges = rootOk && isMap(document.contents) ? document.get('edges', true) : undefined;
    const canWriteEdges = rootOk && (isEmptyYamlNode(existingEdges) || isSeq(existingEdges));
    const heldEdges = isSeq(existingEdges)
      ? new Set(existingEdges.items.flatMap(item => isMap(item) && typeof item.get('name') === 'string' ? [String(item.get('name'))] : []))
      : new Set<string>();
    const candidateEdges = starterEdges.filter(edge => {
      const name = String(edge.get('name'));
      return referencedSet.has(name) && !heldEdges.has(name);
    });
    const productKinds = candidateEdges.length > 0 ? declaredProductKinds(folder, additions) : new Set<string>();
    const edgesToAdd = candidateEdges
      .map(edge => ({ name: String(edge.get('name')), node: filterStarterEdge(document, edge, productKinds) }))
      .filter((entry): entry is { name: string; node: YAMLMap } => entry.node !== undefined);
    if (!canWriteEdges && edgesToAdd.length > 0) {
      return {
        prints: [`${catalogPath}:1: skipped catalogue update: edges is not a YAML sequence`],
        errors: [],
        blocked: true,
        changed: false,
      };
    }

    if (missingRelations.length === 0 && edgesToAdd.length === 0) {
      return { prints: [], errors: [], blocked: false, changed: false };
    }

    ensureMapRoot(document);
    if (missingRelations.length > 0) {
      if (!isMap(document.get('catalog', true))) document.set('catalog', new YAMLMap());
      if (!isMap(document.getIn(['catalog', 'relations'], true))) document.setIn(['catalog', 'relations'], new YAMLMap());
      for (const name of missingRelations) {
        document.setIn(['catalog', 'relations', name], starterNode(document, starterRelations.get(name)!));
      }
    }
    if (edgesToAdd.length > 0) {
      const targetSeq = isSeq(existingEdges) ? existingEdges : new YAMLSeq();
      for (const edge of edgesToAdd) targetSeq.items.push(edge.node);
      if (!isSeq(existingEdges)) document.set('edges', targetSeq);
    }

    return {
      prints: [
        ...missingRelations.map(name => `madarch/catalog.yaml: declares relation ${name} now`),
        ...edgesToAdd.map(edge => `madarch/catalog.yaml: declares edge ${edge.name} now`),
      ],
      errors: [],
      blocked: false,
      changed: true,
    };
  } catch (error) {
    return {
      prints: [],
      errors: [`${catalogPath}:1: could not update catalogue dependencies: ${(error as Error).message}`],
      blocked: true,
      changed: false,
    };
  }
}

/** Atomically writes queued starter kind updates, guarding each file against concurrent edits and symlinks. */
function applyStarterKindUpdates(updates: readonly PendingStarterKindUpdate[]): Pick<CatalogueUpdateResult, 'prints' | 'errors'> & { readonly skipped: boolean } {
  const prints: string[] = [];
  const errors: string[] = [];
  let skipped = false;
  for (const update of updates) {
    const entryAtPath = () => withSpanSync('fs.stat', { 'file.path': update.path }, () => lstatSync(update.path, { throwIfNoEntry: false }));
    const ownDirectory = () => realpathSync(dirname(update.path)) === dirname(update.path);
    const read = () => withSpanSync('fs.read', { 'file.path': update.path }, (span) => {
      const bytes = readFileSync(update.path);
      span.setAttribute('file.bytes', bytes.length);
      return bytes;
    });
    try {
      const updated = writeFileAtomically(update.path, update.current, update.mode, temporary => {
        if (entryAtPath()?.isFile() !== true || !ownDirectory() || update.held === undefined || !read().equals(update.held)) return false;
        withSpanSync('fs.rename', { 'file.path': update.path }, () => renameSync(temporary, update.path));
        return true;
      });
      if (!updated) skipped = true;
      prints.push(updated ? `${update.path}:1: updated to the current starter declaration`
        : `${update.path}:1: skipped catalogue update: declaration changed during the update`);
    } catch (error) {
      errors.push(`${update.path}:1: could not update the starter declaration: ${(error as Error).message}`);
    }
  }
  return { prints, errors, skipped };
}

/** The rules the engine's starter catalogue declares, by id, as that catalogue writes them. */
export function starterRules(catalogue: string = CATALOG_FILES['catalog.yaml']!): Readonly<Record<string, unknown>> {
  const parsed = parseDocument(catalogue).toJS() as { problems?: { rules?: Record<string, unknown> } } | null;
  return parsed?.problems?.rules ?? {};
}

/** The registry the starter catalogue declares: the authorities map and the prefixes map, or nothing where it declares none. */
function starterRegistry(catalogue: string): { readonly authorities?: YAMLMap; readonly prefixes?: YAMLMap } {
  const parsed = parseDocument(catalogue);
  const mapAt = (key: string): YAMLMap | undefined => {
    const node = parsed.getIn(['catalog', key]);
    return isMap(node) ? node : undefined;
  };
  return { authorities: mapAt('concept-authorities'), prefixes: mapAt('concept-prefixes') };
}

/** Writes a value of the starter catalogue into the product's document in the style that catalogue wrote it in. */
function starterNode(document: Document, source: Node): Node {
  const written = document.createNode(source.toJSON());
  copyStyle(source, written);
  return written;
}
/** Gives a written node the style its source node carries, entry by entry: the update writes what the starter writes. */
function copyStyle(source: unknown, written: unknown): void {
  if (isMap(source) && isMap(written)) {
    written.flow = source.flow;
    source.items.forEach((item, index) => {
      const mine = written.items[index];
      if (mine === undefined) return;
      copyStyle(item.key, mine.key);
      copyStyle(item.value, mine.value);
    });
  } else if (isSeq(source) && isSeq(written)) {
    written.flow = source.flow;
    source.items.forEach((item, index) => copyStyle(item, written.items[index]));
  } else if (isScalar(source) && isScalar(written)) {
    // A quoted meaning the starter writes stays quoted in the product, and a plain one stays plain.
    written.type = source.type;
  }
}

/**
 * Adds the registry the product's manifest does not declare — the maps in the starter's order, each entry as the
 * starter writes it — and names the maps that gained entries. A map the product wrote is never replaced: the entries it
 * declares keep the product's own words, and only the starter entries it lacks are appended, so the prefixes it uses
 * name authorities the manifest then holds (ALX-3997).
 */
function writeRegistry(document: Document, registry: { readonly authorities?: YAMLMap; readonly prefixes?: YAMLMap }): string[] {
  // A `catalog:` the product writes as anything but a map — null, a scalar, a sequence — has no path to set, and the
  // file is left as the product wrote it.
  const catalog = document.getIn(['catalog']);
  if (catalog !== undefined && !isMap(catalog)) return [];
  const prints: string[] = [];
  for (const [key, source] of [['concept-authorities', registry.authorities], ['concept-prefixes', registry.prefixes]] as const) {
    if (source === undefined) continue;
    const declared = document.getIn(['catalog', key]);
    if (declared === undefined || declared === null) {
      document.setIn(['catalog', key], starterNode(document, source));
    } else if (isMap(declared)) {
      const held = new Set(declared.items.map(item => String(item.key)));
      const missing = source.items.filter(item => !held.has(String(item.key)));
      if (missing.length === 0) continue;
      // An entry the product declares stands exactly as the product wrote it; only the entries it lacks are added.
      for (const item of missing) document.setIn(['catalog', key, String(item.key)], starterNode(document, item.value as Node));
    } else continue;
    prints.push(`madarch/catalog.yaml: declares ${key} now`);
  }
  return prints;
}

const DECEMBER_QUEUE_KINDS = [
  'madarch/kinds/work/execution/work-order-exception.yaml',
  'madarch/kinds/work/execution/work-reservation.yaml',
] as const;
const DECEMBER_TASK = 'madarch/kinds/work/execution/task.yaml';
const QUEUE_ROLES = ['work-queue', 'work-queue-group', 'subtree-hold', 'priority-waiver'] as const;

/**
 * Recognise the 503 declaration paths shipped by the December 5 everything template.
 * Hash the code-point-sorted paths joined by LF, so local edits to planning files can stand.
 * The task's own predecessor hash separately guards its replacement.
 */
function decemberQueueUpgrade(folder: string, catalogPath: string, document: Document, prints: string[]): PendingStarterKindUpdate[] {
  const taskPath = join(folder, DECEMBER_TASK);
  const task = lstatSync(taskPath, { throwIfNoEntry: false });
  if (!task?.isFile() || realpathSync(dirname(taskPath)) !== dirname(taskPath)) return [];
  const held = withSpanSync('fs.read', { 'file.path': taskPath }, () => readFileSync(taskPath));
  if (!held.toString('utf8').startsWith('id: practice.product-task\n')) return [];
  const starterTask = parseDocument(CATALOG_FILES['work/execution/task.yaml']!);
  starterTask.set('id', 'practice.product-task');
  const currentTask = starterTask.toString({ lineWidth: 0 });
  if (held.equals(Buffer.from(currentTask))) return [];
  const oldTask = createHash('sha256').update(held).digest('hex') ===
    '565cf46f82eb4e6a92a4a94c4efc6888057f4b83a0a5d502fb8819d14e8dfbd4';
  const details = parseDocument(held.toString('utf8')).get('details', true);
  if (!oldTask && (QUEUE_ROLES.every(role => document.hasIn(['semantic-bindings', role])) ||
      (isSeq(details) && details.items.some(detail => isMap(detail) && detail.has('transitions') && detail.has('queue'))))) return [];

  const paths = workingTreeFiles(folder).filesBelow('madarch/kinds')
    .filter(path => kindDeclarationAtPath(path) !== undefined && !(oldTask && DECEMBER_QUEUE_KINDS.some(added => added === path)))
    .sort(byCodePoint);
  if (createHash('sha256').update(paths.join('\n')).digest('hex') !==
      '130c176a662c5585713c05ca227f35550ee47e4cff70603a69da15b7e6d8c8d6') {
    prints.push(`${catalogPath}:1: skipped December queue upgrade: the starter declaration inventory does not match`);
    return [];
  }

  if (!oldTask) {
    throw new Error(`${taskPath}:1: the December queue upgrade requires the unchanged starter task declaration`);
  }

  return [
    { path: taskPath, current: currentTask, held, mode: task.mode & 0o777 },
    ...DECEMBER_QUEUE_KINDS.map(relative => {
      const path = join(folder, relative);
      if (realpathSync(dirname(path)) !== dirname(path) || lstatSync(path, { throwIfNoEntry: false }) !== undefined) {
        throw new Error(`${path}:1: the December queue upgrade conflicts with an existing declaration`);
      }
      return { path, current: CATALOG_FILES[relative.slice('madarch/kinds/'.length)]!, held: undefined, mode: 0o644 };
    }),
  ];
}

function addDecemberQueueMetadata(document: Document, starter: Document, catalogPath: string): string {
  const template = embeddedCatalogueValue('templates/everything.yaml') as { values: Record<string, unknown> };
  const urgency = starter.getIn(['semantic-bindings', 'work-queue', 'values', 'urgency', 'valueSet']);
  if (typeof urgency !== 'string' || template.values[urgency] === undefined) {
    throw new Error(`${catalogPath}:1: the starter queue has no urgency value set`);
  }
  for (const section of ['values', 'semantic-bindings']) {
    const node = document.get(section, true);
    if (isEmptyYamlNode(node)) document.set(section, new YAMLMap());
    else if (!isMap(node)) throw new Error(`${catalogPath}:1: the December queue upgrade requires ${section} to be a YAML mapping`);
  }
  for (const name of [urgency, 'task-status']) {
    if (!document.hasIn(['values', name])) document.setIn(['values', name], template.values[name]);
  }
  for (const role of QUEUE_ROLES) {
    const path = ['semantic-bindings', role];
    const binding = starter.getIn(path, true) as Node;
    if (!document.hasIn(path)) document.setIn(path, starterNode(document, binding));
    else {
      const existing = document.getIn(path, true);
      if (!isMap(existing) || !isDeepStrictEqual(existing.toJSON(), binding.toJSON())) {
        throw new Error(`${catalogPath}:1: the December queue upgrade conflicts with semantic-bindings.${role}`);
      }
    }
  }
  return urgency;
}

/** Roll back writes in reverse order if an upgrade loses a compare-and-swap or a write fails. */
function publishDecemberQueue(updates: readonly PendingStarterKindUpdate[]): CatalogueUpdateResult {
  const applied: PendingStarterKindUpdate[] = [];
  const errors: string[] = [];
  const matches = (path: string, expected: Buffer | undefined): boolean => {
    if (realpathSync(dirname(path)) !== dirname(path)) return false;
    const entry = lstatSync(path, { throwIfNoEntry: false });
    return expected === undefined ? entry === undefined : entry?.isFile() === true && readFileSync(path).equals(expected);
  };
  for (const update of updates) {
    try {
      const wrote = writeFileAtomically(update.path, update.current, update.mode, temporary => {
        if (!matches(update.path, update.held)) return false;
        if (update.held === undefined) linkSync(temporary, update.path);
        else renameSync(temporary, update.path);
        return true;
      });
      if (!wrote) throw new Error('declaration changed during the update');
      applied.push(update);
    } catch (error) {
      errors.push(`${update.path}:1: could not publish the December queue upgrade: ${(error as Error).message}`);
      break;
    }
  }
  if (errors.length === 0) {
    return { prints: applied.map(update => `${update.path}:1: published December queue declaration`), errors, exit: 0 };
  }
  for (const update of applied.reverse()) {
    try {
      const expected = Buffer.from(update.current);
      if (!matches(update.path, expected)) throw new Error('declaration changed after publication');
      if (update.held === undefined) withSpanSync('fs.remove', { 'file.path': update.path }, () => rmSync(update.path));
      else if (!writeFileAtomically(update.path, update.held.toString('utf8'), update.mode, temporary => {
        if (!matches(update.path, expected)) return false;
        renameSync(temporary, update.path);
        return true;
      })) throw new Error('declaration changed during rollback');
    } catch (error) {
      errors.push(`${update.path}:1: could not roll back the December queue upgrade: ${(error as Error).message}`);
    }
  }
  return { prints: [], errors, exit: 1 };
}

/**
 * `madarch catalogue update` (ALX-3472; the review's second finding): the Problems page runs the rules the product's own
 * manifest declares, so a rule the engine's starter catalogue gained reaches a product that already existed only when
 * that product's `madarch/catalog.yaml` declares it. A rule the product states — plain or switched off — stands
 * as the product wrote it. Registered kind upgrades also replace recognized older starter copies in place.
 * A kinds-only update keeps the catalogue metadata intact so it can run separately from a registry migration.
 *
 * The same command carries the concept-id registry (ALX-3997): a product made before the starter set declared
 * `catalog.concept-authorities` and `catalog.concept-prefixes` gains both maps, and a product that declares either map
 * keeps every entry it wrote and gains only the starter's remaining entries; that is what lets the reader check its
 * concept ids without the product's own vocabulary being rewritten. The product's file keeps its formatting: the
 * document that is written is the one that was read, with the missing rules added in the starter's own flow style on one
 * line each and the registry written as the starter writes it.
 *
 * Unmodified legacy starter planning and requirements kinds also gain their new person origin. Customized kinds are
 * never rewritten. The running product's manifest watcher republishes changed declarations.
 *
 * A product with no manifest has nothing to update (it is a draft), and a manifest the YAML reader refuses is reported as
 * the file it is, never rewritten.
 */
export function updateProductCatalogue(options: {
  readonly productFolder: string;
  readonly catalogue?: string;
  readonly kindsOnly?: boolean;
}): CatalogueUpdateResult {
  const rawPath = join(options.productFolder, 'madarch/catalog.yaml');
  let rawEntry;
  try {
    rawEntry = withSpanSync('fs.stat', { 'file.path': rawPath }, () => lstatSync(rawPath, { throwIfNoEntry: false }));
  } catch (error) {
    return { prints: [], errors: [`${rawPath}:1: could not update the catalogue: ${(error as Error).message}`], exit: 1 };
  }
  if (rawEntry === undefined) {
    return { prints: [], errors: [`${rawPath}: the product has no manifest, so there is no catalogue to update`], exit: 2 };
  }

  const folder = realpathSync(options.productFolder);
  const catalogPath = join(folder, 'madarch/catalog.yaml');
  const entryAtPath = () => withSpanSync('fs.stat', { 'file.path': catalogPath }, () => lstatSync(catalogPath, { throwIfNoEntry: false }));
  const ownDirectory = () => realpathSync(dirname(catalogPath)) === dirname(catalogPath);
  const readCatalogBytes = () => withSpanSync('fs.read', { 'file.path': catalogPath }, (span) => {
    const bytes = readFileSync(catalogPath);
    span.setAttribute('file.bytes', bytes.length);
    return bytes;
  });

  const initialEntry = entryAtPath();
  if (initialEntry === undefined) {
    return { prints: [], errors: [`${catalogPath}: the product has no manifest, so there is no catalogue to update`], exit: 2 };
  }
  if (!initialEntry.isFile() || !ownDirectory()) {
    return {
      prints: [`${catalogPath}:1: skipped catalogue update: declaration or its directory is linked or is not a regular file`],
      errors: [],
      exit: 0,
    };
  }

  let heldBytes: Buffer;
  try {
    heldBytes = readCatalogBytes();
  } catch (error) {
    return { prints: [], errors: [`${catalogPath}:1: could not update the catalogue: ${(error as Error).message}`], exit: 1 };
  }
  const document = parseDocument(heldBytes.toString('utf8'));
  if (document.errors.length > 0) return { prints: [], errors: [`${catalogPath}: ${document.errors[0]!.message}`], exit: 2 };

  const baseline = baselineFindingCounts(folder);
  const starterCatalogue = options.catalogue ?? CATALOG_FILES['catalog.yaml']!;
  const inspected = inspectStarterKinds(folder);
  let december: PendingStarterKindUpdate[] = [];
  let decemberUrgency: string | undefined;
  if (options.kindsOnly !== true && options.catalogue === undefined) {
    try {
      december = decemberQueueUpgrade(folder, catalogPath, document, inspected.prints);
      if (december.length > 0) decemberUrgency = addDecemberQueueMetadata(document, parseDocument(starterCatalogue), catalogPath);
    } catch (error) {
      return { prints: [], errors: [(error as Error).message], exit: 1 };
    }
  }
  const updates = [...inspected.updates, ...december];
  const additions = december.filter(update => update.held === undefined).map(update => update.path.slice(folder.length + 1));
  let dependencies = prepareKindDependencies(
    folder,
    catalogPath,
    document,
    starterCatalogue,
    referencedKindRelations([...inspected.activeSources, ...december.map(update => update.current)]),
    additions,
  );

  const prints = [...inspected.prints];
  const errors = [...inspected.errors, ...dependencies.errors];
  if (dependencies.blocked) {
    prints.push(...dependencies.prints);
    return { prints, errors, exit: errors.length === 0 ? 0 : 1 };
  }

  let metadataNotes: string[] = [];
  let metadataPrints = options.kindsOnly === true ? [] : collectCatalogueMetadataChanges(document, starterCatalogue, folder, updates, metadataNotes);
  if (metadataPrints.length > 0 || dependencies.changed || updates.length > 0) {
    try {
      if (entryAtPath()?.isFile() !== true || !ownDirectory() || !readCatalogBytes().equals(heldBytes)) {
        prints.push(`${catalogPath}:1: skipped catalogue update: declaration changed during the update`);
        return { prints, errors, exit: errors.length === 0 ? 0 : 1 };
      }
    } catch (error) {
      errors.push(`${catalogPath}:1: could not update the catalogue: ${(error as Error).message}`);
      return { prints, errors, exit: 1 };
    }
  }
  // Validate the whole proposed result before writing, even when the product already has findings:
  // the baseline is subtracted, so an existing finding stands and only a newly introduced one refuses the update.
  const introduced = introducedFindings(folder, document.toString({ lineWidth: 0 }), updates, baseline);
  if (introduced.length > 0) {
    errors.push(...introduced.map(finding => `${finding.file}:${finding.line}: ${finding.message}`));
    return { prints, errors, exit: 1 };
  }

  if (december.length > 0) {
    if (errors.length > 0) return { prints, errors, exit: 1 };
    const proposed = document.toString({ lineWidth: 0 });
    const read = readKindsFrom(productFilesWith(folder, proposed, updates), folder);
    if (!read.present || !QUEUE_ROLES.every(role => read.manifest.semanticBindings?.has(role)) ||
        !read.manifest.values?.has(decemberUrgency!) || !read.manifest.kinds.get('task')?.statusWorkflow) {
      return { prints, errors: [`${catalogPath}:1: the proposed December queue contract is incomplete`], exit: 1 };
    }
    for (const [edge, behaviour] of [['parent', 'hierarchy'], ['blocks', 'acyclic'], ['work-reservation-root', 'reservation-root']] as const) {
      if (read.manifest.edges?.get(edge)?.behaviour !== behaviour) {
        return { prints, errors: [`${catalogPath}:1: the December queue upgrade requires edge "${edge}" with behaviour "${behaviour}"`], exit: 1 };
      }
    }
    const publication = publishDecemberQueue([...updates, {
      path: catalogPath,
      current: proposed,
      held: heldBytes,
      mode: initialEntry.mode & 0o777,
    }]);
    if (publication.exit !== 0) return publication;
    return { ...publication, prints: [...prints, ...metadataNotes, ...metadataPrints, ...dependencies.prints, ...publication.prints] };
  }

  let finalDocument = document;
  if (inspected.updates.length > 0) {
    const applied = applyStarterKindUpdates(inspected.updates);
    prints.push(...applied.prints);
    errors.push(...applied.errors);
    if (applied.skipped || applied.errors.length > 0) {
      finalDocument = parseDocument(heldBytes.toString('utf8'));
      dependencies = prepareKindDependencies(
        folder,
        catalogPath,
        finalDocument,
        starterCatalogue,
        referencedKindRelations(currentStarterSources(folder, inspected.assets)),
      );
      if (dependencies.blocked) {
        prints.push(...dependencies.prints);
        errors.push(...dependencies.errors);
        return { prints, errors, exit: errors.length === 0 ? 0 : 1 };
      }
      metadataNotes = [];
      metadataPrints = options.kindsOnly === true ? [] : collectCatalogueMetadataChanges(finalDocument, starterCatalogue, folder, [], metadataNotes);
      const again = introducedFindings(folder, finalDocument.toString({ lineWidth: 0 }), [], baseline);
      if (again.length > 0) {
        errors.push(...again.map(finding => `${finding.file}:${finding.line}: ${finding.message}`));
        return { prints, errors, exit: 1 };
      }
    }
  }

  if (metadataPrints.length > 0 || dependencies.changed) {
    // Serialize metadata and dependency updates together once and compare against the bytes read before parsing.
    const written = finalDocument.toString({ lineWidth: 0 });
    try {
      const updated = writeFileAtomically(catalogPath, written, initialEntry.mode & 0o777, temporary => {
        if (entryAtPath()?.isFile() !== true || !ownDirectory() || !readCatalogBytes().equals(heldBytes)) return false;
        withSpanSync('fs.rename', { 'file.path': catalogPath }, () => renameSync(temporary, catalogPath));
        return true;
      });
      if (!updated) {
        prints.push(`${catalogPath}:1: skipped catalogue update: declaration changed during the update`);
        return { prints, errors, exit: errors.length === 0 ? 0 : 1 };
      }
      prints.unshift(...metadataPrints);
      prints.push(...dependencies.prints);
    } catch (error) {
      errors.push(`${catalogPath}:1: could not update the catalogue: ${(error as Error).message}`);
      return { prints, errors, exit: 1 };
    }
  }

  prints.unshift(...metadataNotes);
  if (prints.length === 0 && errors.length === 0) {
    prints.push(options.kindsOnly === true ? 'Starter kind declarations: nothing changed'
      : 'madarch/catalog.yaml: every starter rule is declared; nothing changed');
  }
  return { prints, errors, exit: errors.length === 0 ? 0 : 1 };
}

type CandidateFinding = { readonly file: string; readonly line: number; readonly message: string };

/** The product's files with the proposed catalogue and queued kind updates overlaid. */
function productFilesWith(folder: string, catalogText: string, updates: readonly PendingStarterKindUpdate[]) {
  const files = workingTreeFiles(folder);
  const pending = new Map(updates.map(update => [update.path, update.current]));
  const additions = updates.filter(update => update.held === undefined).map(update => update.path.slice(folder.length + 1));
  return {
    ...files,
    filesBelow: (path: string) => [...files.filesBelow(path), ...additions.filter(file => file.startsWith(path + '/'))],
    has: (path: string) => path === 'madarch/catalog.yaml' || pending.has(join(folder, path)) || files.has(path),
    text: (path: string) => path === 'madarch/catalog.yaml' ? catalogText
      : pending.get(join(folder, path)) ?? files.text(path),
    size: (path: string) => path === 'madarch/catalog.yaml' ? Buffer.byteLength(catalogText)
      : pending.has(join(folder, path)) ? Buffer.byteLength(pending.get(join(folder, path))!)
        : files.size(path),
  };
}

function findingMultiplicity(findings: readonly { readonly file: string; readonly message: string }[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const finding of findings) {
    const key = `${finding.file}\0${finding.message}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function baselineFindingCounts(folder: string): Map<string, number> {
  const read = readKindsFrom(workingTreeFiles(folder), folder);
  return findingMultiplicity(read.present ? read.manifest.findings : []);
}

/** Findings the proposed catalogue and kind files would add to the product's current findings. */
function introducedFindings(folder: string, catalogText: string, updates: readonly PendingStarterKindUpdate[], baseline: ReadonlyMap<string, number>): CandidateFinding[] {
  const read = readKindsFrom(productFilesWith(folder, catalogText, updates), folder);
  if (!read.present) return [];
  const counts = new Map(baseline);
  const added: CandidateFinding[] = [];
  for (const finding of read.manifest.findings) {
    const key = `${finding.file}\0${finding.message}`;
    const left = counts.get(key) ?? 0;
    if (left > 0) counts.set(key, left - 1);
    else added.push({ file: finding.file, line: finding.line, message: finding.message });
  }
  return added;
}

/** Kind ids whose prefixes neither the product nor the starter registry declares. */
function uncoveredConceptPrefixes(
  document: Document,
  registry: { readonly prefixes?: YAMLMap },
  folder: string,
  updates: readonly PendingStarterKindUpdate[],
): { readonly prefix: string; readonly kind: string }[] {
  if (registry.prefixes === undefined) return [];
  const declared = isMap(document.contents) ? document.getIn(['catalog', 'concept-prefixes'], true) : undefined;
  const known = new Set<string>();
  if (isMap(declared)) for (const item of declared.items) known.add(String(item.key));
  for (const item of registry.prefixes.items) known.add(String(item.key));
  const read = readKindsFrom(productFilesWith(folder, document.toString({ lineWidth: 0 }), updates), folder);
  if (!read.present) return [];
  const entries = read.manifest.catalog?.kinds;
  if (entries === undefined) return [];
  const unknown = new Map<string, string>();
  for (const entry of entries.values()) {
    const prefix = conceptPrefixOf(entry.id);
    if (known.has(prefix) || unknown.has(prefix)) continue;
    unknown.set(prefix, entry.name);
  }
  return [...unknown.entries()].sort((left, right) => byCodePoint(left[0], right[0]))
    .map(([prefix, kind]) => ({ prefix, kind }));
}

function collectCatalogueMetadataChanges(document: Document, catalogue: string, folder: string, updates: readonly PendingStarterKindUpdate[], notes: string[]): string[] {
  if (!hasMapRoot(document)) return [];
  const problemsNode = isMap(document.contents) ? document.get('problems', true) : undefined;
  const canWriteProblems = isEmptyYamlNode(problemsNode) || isMap(problemsNode);
  const rulesNode = isMap(problemsNode) ? problemsNode.get('rules', true) : undefined;
  const canWriteRules = canWriteProblems && (isEmptyYamlNode(rulesNode) || isMap(rulesNode));
  const rules = starterRules(catalogue);
  const declared = isMap(rulesNode) ? rulesNode : undefined;
  const held = declared !== undefined ? new Set(declared.items.map(item => String(item.key))) : new Set<string>();
  const missing = canWriteRules ? Object.keys(rules).filter(id => !held.has(id)).sort(byCodePoint) : [];
  const registry = starterRegistry(catalogue);
  const uncovered = uncoveredConceptPrefixes(document, registry, folder, updates);
  const registryPrints = uncovered.length > 0 ? [] : writeRegistry(document, registry);
  notes.push(...uncovered.map(({ prefix, kind }) =>
    `madarch/catalog.yaml: skipped concept registry: kind "${kind}" uses prefix "${prefix}" that the product and starter registry do not declare`));
  if (missing.length > 0) {
    ensureMapRoot(document);
    if (!isMap(document.get('problems', true))) document.set('problems', new YAMLMap());
    if (!isMap(document.getIn(['problems', 'rules'], true))) document.setIn(['problems', 'rules'], new YAMLMap());
    for (const id of missing) {
      // The starter writes a rule as one flow line, and so does the update.
      const node = document.createNode(rules[id]);
      if (isMap(node)) node.flow = true;
      document.setIn(['problems', 'rules', id], node);
    }
  }
  const sourceBindings = parseDocument(catalogue).get('semantic-bindings', true);
  const targetBindings = document.get('semantic-bindings', true);
  const bindings: string[] = [];
  if (isMap(sourceBindings) && (isEmptyYamlNode(targetBindings) || isMap(targetBindings))) {
    if (!isMap(targetBindings)) document.set('semantic-bindings', new YAMLMap());
    const candidates: string[] = [];
    for (const pair of sourceBindings.items) {
      const role = String(pair.key);
      if (document.hasIn(['semantic-bindings', role]) || !isMap(pair.value)) continue;
      document.setIn(['semantic-bindings', role], starterNode(document, pair.value as Node));
      candidates.push(role);
    }
    const candidateText = document.toString({ lineWidth: 0 });
    const read = readKindsFrom(productFilesWith(folder, candidateText, updates), folder);
    for (const role of candidates) {
      if (!read.present || !read.manifest.semanticBindings?.has(role)) document.deleteIn(['semantic-bindings', role]);
      else bindings.push(`madarch/catalog.yaml: declares semantic binding ${role} now`);
    }
  }
  return [...missing.map(id => `madarch/catalog.yaml: declares ${id} now`), ...registryPrints, ...bindings];
}


/** Finds a product for local command routing without interpreting repository declarations. */
export function findWorkspaceLocation(folder: string): ReturnType<typeof readProductLocation> | undefined {
  return existsSync(join(folder, MANIFEST_FILE)) ? readProductLocation(folder) : undefined;
}

/** Resolves a duplicate only for the operation that is about to author a workspace entry. */
export function repositoryAdditionConflict(folder: string, name: string): ManifestRefusal | undefined {
  const read = readProduct(folder);
  if (!read.ok) return read;
  const index = read.product.repos.findIndex(repo => repo.name === name);
  if (index === -1) return undefined;
  const file = join(folder, MANIFEST_FILE);
  return refusal(file, repositoryDeclarationLine(folder, index),
    `the manifest ${file} already declares the code repository "${name}": each repository is declared once, and clones into its own folder`);
}

/** Prevents init from creating a second product for a checkout already connected by the author. */
export function workspaceOwnsCheckout(folder: string, checkout: string): ProductLocation | undefined {
  const read = readProduct(folder);
  if (!read.ok) return undefined;
  for (const repo of read.product.repos) {
    try {
      if (sameFolder(realpathSync(join(folder, 'repos', repo.name)), checkout)) {
        return { id: read.product.id, name: read.product.name, folder: read.product.folder };
      }
    } catch { /* A checkout absent from this machine cannot be the local source. */ }
  }
  return undefined;
}

/** Holds the workspace bytes inside the writer until the rename commits or is rolled back. */
export function prepareWorkspaceRename(folder: string, name: string): {
  apply(target: string): void;
  restore(target: string): void;
} {
  const before = readManifestText(folder);
  const after = manifestNamed(before, name);
  const write = (target: string, content: string): void => {
    const file = join(target, MANIFEST_FILE);
    withSpanSync('fs.write', { 'file.path': file, 'file.bytes': Buffer.byteLength(content) }, () => writeFileSync(file, content));
  };
  return { apply: target => write(target, after), restore: target => write(target, before) };
}

/** Holds both sides of a workspace edit inside the writer through Git commit and rollback. */
export function prepareWorkspaceRepositoryAddition(folder: string, repository: ProductRepo): {
  apply(): void;
  restore(): void;
} {
  const file = join(folder, MANIFEST_FILE);
  const before = readManifestText(folder);
  const after = manifestWithRepo(before, repository);
  return { apply: () => { writeFileAtomically(file, after); }, restore: () => { writeFileAtomically(file, before); } };
}

/** Writes a whole file by renaming a complete sibling into place. */
export function writeFileAtomically(file: string, content: string, mode = withSpanSync('fs.stat', { 'file.path': file }, () => statSync(file)).mode & 0o777, replace?: (temporary: string) => boolean): boolean {
  const temporary = `${file}.madarch-${randomUUID()}.tmp`;
  try {
    withSpanSync('fs.write', { 'file.path': temporary, 'file.bytes': Buffer.byteLength(content) }, () => writeFileSync(temporary, content, { flag: 'wx', mode }));
    if (replace !== undefined) return replace(temporary);
    renameSync(temporary, file);
    return true;
  } finally {
    withSpanSync('fs.remove', { 'file.path': temporary }, () => rmSync(temporary, { force: true }));
  }
}

/** One code repository's bootstrap report: cloned now, present and left as it is, or failed with its message. */
export interface RepoReport {
  /** The repository the report is about, as the manifest declares it. */
  name: string;
  /** The url it is cloned from. */
  url: string;
  /** What the step did, or failed to do. */
  state: 'cloned' | 'present' | 'failed';
  /** Uncommitted changes in a checkout left standing: `null` where the state could not be read. */
  dirty: boolean | null;
  /** The failure's own words, set for `failed` and for a present checkout whose state was unreadable. */
  message?: string;
}

/** How cloning what the manifest declares ended; each declared repository carries its own report. */
type BootstrapResult =
  | { outcome: 'bootstrapped'; folder: string; repos: RepoReport[] }
  | { outcome: 'refused'; message: string; file?: string; line?: number };

/**
 * Provisions local checkouts for an explicitly invoked clone or bootstrap. This authoring operation grants no source
 * access and publishes no declaration. Clones the code repositories the manifest declares into `repos/<name>`. A
 * checkout already there is never replaced: it is reported, as dirty when it
 * has uncommitted changes, and left as it is — a person's work in it is not
 * this command's to discard. One report per repository, and a repository that
 * could not be cloned is reported too, so the caller sees every outcome of
 * one run.
 */
export function bootstrapProduct(options: { folder?: string; gitEnv?: GitEnv } = {}): BootstrapResult {
  const read = readProduct(options.folder ?? '.');
  if (!read.ok) return { outcome: 'refused', message: read.message, file: read.file, line: read.line };
  const folder = read.product.folder;
  const reposFolder = join(folder, 'repos');
  const reports: RepoReport[] = [];

  for (const repo of read.product.repos) {
    const url = repo.url ?? '';
    const target = join(reposFolder, repo.name);
    if (repo.url === undefined && !existsSync(target)) {
      reports.push({ name: repo.name, url: '', state: 'failed', dirty: false, message: `the linked repository ${repo.name} has no origin url and cannot be cloned into ${target}` });
      continue;
    }
    if (existsSync(target)) {
      if (!withSpanSync('fs.stat', { 'file.path': target }, () => statSync(target)).isDirectory()) {
        reports.push({ name: repo.name, url, state: 'failed', dirty: false, message: `${target} is not a folder: a checkout is a folder, and that name is taken by something else` });
        continue;
      }
      // A checkout of its own, or nothing this step can report on: a
      // folder that is no repository would answer `git status` with the
      // repository around it, and its report would be about someone else's
      // work. It is named for what it is and left alone.
      const top = runGit(target, ['rev-parse', '--show-toplevel'], options.gitEnv);
      if (!top.ok || resolve(realpathSync(top.output)) !== resolve(realpathSync(target))) {
        reports.push({ name: repo.name, url, state: 'failed', dirty: false, message: `${target} is not a git checkout of its own: something else of that name is there, and this program leaves it alone` });
        continue;
      }
      const status = porcelainStatus(target, options.gitEnv);
      reports.push({
        name: repo.name,
        url,
        state: 'present',
        // Unknown is not clean: a checkout whose state could not be read is
        // reported as it is found, never as one that is up to date.
        dirty: status.ok ? status.output !== '' : null,
        message: status.ok ? undefined : `left alone, and its state could not be read: ${status.output}`,
      });
      continue;
    }
    try {
      withSpanSync('fs.mkdir', { 'file.path': reposFolder }, () => mkdirSync(reposFolder, { recursive: true }));
    } catch (error) {
      reports.push({ name: repo.name, url, state: 'failed', dirty: false, message: `the folder ${reposFolder} could not be created: ${(error as Error).message}` });
      continue;
    }
    const args = ['clone', '--quiet'];
    if (repo.branch !== undefined) args.push('--branch', repo.branch);
    args.push(url, target);
    const clone = runGit(folder, args, options.gitEnv);
    if (!clone.ok)
      reports.push({ name: repo.name, url, state: 'failed', dirty: false, message: `git clone failed for ${url} into ${target}: ${clone.output}` });
    else reports.push({ name: repo.name, url, state: 'cloned', dirty: false });
  }
  return { outcome: 'bootstrapped', folder, repos: reports };
}

/** A new starter catalogue may only be seeded where its declaration entries are absent. */
export function existingStarterCatalogue(folder: string, kindPaths: readonly string[]): string | undefined {
  const paths = [join(folder, 'madarch/catalog.yaml'), ...kindPaths.map(path => join(folder, 'madarch/kinds', path))];
  return paths.find(path => lstatSync(path, { throwIfNoEntry: false }) !== undefined);
}
