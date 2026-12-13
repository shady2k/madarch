#!/usr/bin/env bun
/**
 * `bun run check:concept-ids` (ALX-3995): the catalogue's canonical concept ids keep the prefix the registry declares
 * for them, and the reviewed `practice.*` → `local.*` map names exactly the ids the rename moved.
 *
 *   bun run check:concept-ids
 *
 * The command reads every file of `catalog/` as the starter set ships it, collects the `id:` a declaration writes at
 * the top of its file, and reads the map `docs/system/catalog-concept-ids-map.md`. Six things must hold:
 *
 * 1. no concept id begins with `practice`, the retired prefix;
 * 2. a map row names one old id under `practice.` and one new id under `local.`, and the name after the first dot is
 *    the same on both sides;
 * 3. the old ids are unique, the new ids are unique, and the rows stand in code-point order of the old id;
 * 4. the catalogue declares every new id the map names, and no old id;
 * 5. every concept id the catalogue declares under `local.` is one the map names, so a local concept added later is a
 *    reviewed row here rather than an id nobody read;
 * 6. the registry declares `local` under the `local` authority and declares no `practice`.
 *
 * A finding is printed as `<full path>:<line>: <the words>`, naming the id it is about, and the command exits 1; a run
 * that finds nothing names the counts and exits 0.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { LineCounter, parse, parseDocument } from 'yaml';
import { byCodePoint } from '../src/model/order.js';
import { lineLocator } from '../src/model/yaml-position.js';
import { CATALOG_FILES } from '../src/knowledge/catalog-assets.js';

const ROOT = resolve(import.meta.dir, '..');
const MAP = 'docs/system/catalog-concept-ids-map.md';
const RETIRED = 'practice';
const LOCAL = 'local';

interface Declaration { readonly file: string; readonly line: number; readonly id: string }
interface Row { readonly line: number; readonly old: string; readonly next: string }
interface Finding { readonly file: string; readonly line: number; readonly message: string }

/** The prefix of a concept id: the word before its first dot. */
function prefixOf(id: string): string {
  const dot = id.indexOf('.');
  return dot < 0 ? id : id.slice(0, dot);
}

/** The name of a concept id: everything after its first dot. */
function nameOf(id: string): string {
  const dot = id.indexOf('.');
  return dot < 0 ? '' : id.slice(dot + 1);
}

/**
 * The concept a kind file declares at its top level: the `id` pair the file's own document holds, read with the YAML
 * parser the catalogue loader reads it with, so a key written in any order or a quoted id is the declaration it is. A
 * file that nests `id` under a key (`template:`) declares no concept of its own, and neither does one that holds a
 * sequence at its top level.
 */
export function conceptIdOf(text: string): { id: string; line: number } | undefined {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter });
  const body = doc.toJS({ maxAliasCount: 100 }) as unknown;
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const id = (body as Record<string, unknown>)['id'];
  if (typeof id !== 'string' || id === '') return undefined;
  return { id, line: lineLocator(doc, lineCounter)(['id']) };
}

/** Every concept a declaration writes at the top level of its file, with the file and the line. A kind file states its
 * concept's `id:`; a template page, whose `id:` stands under its `template:` key, is the page's name, not a concept's. */
export function declarationsOf(files: Readonly<Record<string, string>>): Declaration[] {
  const found: Declaration[] = [];
  for (const [path, text] of Object.entries(files).sort(([a], [b]) => byCodePoint(a, b))) {
    if (!path.endsWith('.yaml')) continue;
    const concept = conceptIdOf(text);
    if (concept === undefined) continue;
    found.push({ file: `catalog/${path}`, line: concept.line, id: concept.id });
  }
  return found;
}

/** The rows of the reviewed map, read from its two-column table. */
function rowsOf(text: string, file: string): Row[] {
  const rows: Row[] = [];
  text.split('\n').forEach((line, index) => {
    if (!line.startsWith('| `')) return;
    const cells = line.split('|').map(cell => cell.trim());
    const old = cells[1] ?? '';
    const next = cells[2] ?? '';
    if (!old.endsWith('`') || !next.endsWith('`')) {
      process.stderr.write(`${join(ROOT, file)}:${index + 1}: a map row states one old id and one new id, both in backticks\n`);
      process.exit(2);
    }
    rows.push({ line: index + 1, old: old.slice(1, -1), next: next.slice(1, -1) });
  });
  return rows;
}

function main(): number {
  const findings: Finding[] = [];
  const file = join(ROOT, MAP);
  const rows = rowsOf(readFileSync(file, 'utf8'), MAP);
  const declarations = declarationsOf(CATALOG_FILES);
  const declared = new Set(declarations.map(declaration => declaration.id));
  const registry = parse(CATALOG_FILES['catalog.yaml']!).catalog?.['concept-prefixes'] as Record<string, { authority?: string }> | undefined;

  // 1. No declaration carries the retired prefix any more.
  for (const declaration of declarations) {
    if (prefixOf(declaration.id) !== RETIRED) continue;
    findings.push({ file: join(ROOT, declaration.file), line: declaration.line, message: `concept id "${declaration.id}" begins with the retired prefix "${RETIRED}": the concepts the product's own catalogue declares begin with "${LOCAL}"` });
  }

  // 2. Every row is a rename of the first segment and of nothing else.
  for (const row of rows) {
    if (prefixOf(row.old) !== RETIRED || prefixOf(row.next) !== LOCAL || nameOf(row.old) !== nameOf(row.next) || nameOf(row.old) === '') {
      findings.push({ file, line: row.line, message: `the row "${row.old}" → "${row.next}" is not one rename of the prefix "${RETIRED}" to "${LOCAL}" with the name after the dot kept` });
    }
  }

  // 3. Both sides are unique, and the rows are ordered by the old id.
  const seenOld = new Map<string, number>();
  const seenNext = new Map<string, number>();
  let previous: string | undefined;
  for (const row of rows) {
    const twiceOld = seenOld.get(row.old);
    if (twiceOld !== undefined) findings.push({ file, line: row.line, message: `the map names "${row.old}" twice, here and at line ${twiceOld}` });
    else seenOld.set(row.old, row.line);
    const twiceNext = seenNext.get(row.next);
    if (twiceNext !== undefined) findings.push({ file, line: row.line, message: `the map names "${row.next}" twice, here and at line ${twiceNext}` });
    else seenNext.set(row.next, row.line);
    if (previous !== undefined && byCodePoint(previous, row.old) > 0) findings.push({ file, line: row.line, message: `the row "${row.old}" stands after "${previous}", and the map is ordered by the old id in code-point order` });
    previous = row.old;
  }

  // 4. The catalogue declares each new id, and no old one.
  const declarationOf = new Map<string, Declaration>();
  for (const declaration of declarations) if (!declarationOf.has(declaration.id)) declarationOf.set(declaration.id, declaration);
  for (const row of rows) {
    if (!declared.has(row.next)) findings.push({ file, line: row.line, message: `the map names "${row.next}", and the catalogue declares no concept id of that name` });
    if (declared.has(row.old)) {
      const declaration = declarationOf.get(row.old)!;
      findings.push({ file: join(ROOT, declaration.file), line: declaration.line, message: `concept id "${row.old}" is still declared, and the reviewed map moved it to "${row.next}"` });
    }
  }

  // 5. Every local id the catalogue declares is a reviewed one.
  for (const declaration of declarations) {
    if (prefixOf(declaration.id) !== LOCAL || seenNext.has(declaration.id)) continue;
    findings.push({ file: join(ROOT, declaration.file), line: declaration.line, message: `concept id "${declaration.id}" is not in ${MAP}: a concept the product's own catalogue declares is a row of the reviewed map` });
  }

  // 6. The registry names the prefix the declarations use, and no longer the one they left.
  if (registry === undefined) findings.push({ file: join(ROOT, 'catalog/catalog.yaml'), line: 1, message: 'the catalogue declares no "catalog.concept-prefixes" registry' });
  else {
    const local = registry[LOCAL];
    if (local === undefined) findings.push({ file: join(ROOT, 'catalog/catalog.yaml'), line: 1, message: `the registry declares no "${LOCAL}" prefix, and the product's own concept ids begin with it` });
    else if (local.authority !== LOCAL) findings.push({ file: join(ROOT, 'catalog/catalog.yaml'), line: 1, message: `the registry declares "${LOCAL}" under the authority "${local.authority}", and the product defines those concepts itself` });
    if (registry[RETIRED] !== undefined) findings.push({ file: join(ROOT, 'catalog/catalog.yaml'), line: 1, message: `the registry still declares the retired prefix "${RETIRED}"` });
  }

  for (const finding of findings) process.stderr.write(`${finding.file}:${finding.line}: ${finding.message}\n`);
  if (findings.length > 0) {
    process.stderr.write(`concept ids: ${findings.length} finding${findings.length === 1 ? '' : 's'}\n`);
    return 1;
  }
  process.stdout.write(`concept ids: ${declarations.length} declarations, ${declared.size} canonical ids, ${rows.length} renamed; ${join(ROOT, MAP)}\n`);
  return 0;
}

if (import.meta.main) process.exit(main());
