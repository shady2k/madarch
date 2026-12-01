import { createHash } from 'node:crypto';
/**
 * The glossary plugin (decision 0035, items 3 and 8): it reads a glossary
 * document and answers the terms it states, in either of the two shapes a
 * glossary is written in — a list item that opens with a bold term, or a
 * paragraph that opens with one followed by a colon — with the definition under
 * it, its synonyms and its code names, and the lines the term stands on.
 *
 * The documents are the graph's file vertices and their content, which the host answers: the plugin reads no
 * repository and walks no folder (items 9 and 15). The structure is read by Bun's Markdown parser; the
 * lines are counted by the scan that finds the blocks, because a renderer gives
 * no positions. Nothing is guessed: a block that does not open with a bold term
 * is no term, and a term whose definition is empty is answered as it stands.
 */
import { fileInOutputScope, graphFileBlobs, planFileOutput, type ExtractContext, type Unit, type UnitResult, type EdgeResult, type Evidence, type GraphVertex, type VertexResult } from 'madarch-plugin-sdk';
import { lineStartsOf, usageMatcher } from './usages.js';

/** The kind the plugin fills. */
const TERM_KIND = 'doc.term';

/** The marker the parser's `strong` callback wraps a bold run in, so the first one is the term. */
const OPEN = '\u0001madarch-term\u0001';
const CLOSE = '\u0002';

/** One term a document states. */
interface Term {
  readonly name: string;
  readonly definition: string;
  readonly synonyms: readonly string[];
  readonly code: readonly string[];
  readonly lineStart: number;
  readonly lineEnd: number;
}

/** One block of a document: a list item or a paragraph, with the lines it stands on. */
interface Block {
  readonly form: 'item' | 'paragraph';
  readonly text: string;
  readonly lineStart: number;
  readonly lineEnd: number;
}

/** Whether a line opens or closes a fenced code block. */
function fenceOf(line: string): string | null {
  const trimmed = line.trimStart();
  if (trimmed.startsWith('```')) return '```';
  if (trimmed.startsWith('~~~')) return '~~~';
  return null;
}

/** The text after a top-level item's bullet, or null when the line opens no such item. */
function itemStart(line: string): string | null {
  if (line.startsWith('  ') || line.startsWith('\t')) return null;
  for (const bullet of ['- ', '* ', '+ ']) if (line.startsWith(bullet)) return line.slice(bullet.length);
  return null;
}

/**
 * The blocks of a Markdown document, with their lines: a top-level list item and its continuation, or a paragraph
 * and its lines. A fenced block never opens one, a heading closes the block before it, and a blank line ends a
 * paragraph.
 */
function blocksOf(text: string): Block[] {
  const lines = text.split('\n');
  const blocks: Block[] = [];
  let fence: string | null = null;
  let held: { form: 'item' | 'paragraph'; lines: string[]; lineStart: number } | null = null;
  const close = (): void => {
    if (held === null) return;
    const body = held.lines.join('\n').replace(/\s+$/u, '');
    if (body.trim() !== '') blocks.push({ form: held.form, text: body, lineStart: held.lineStart, lineEnd: held.lineStart + held.lines.length - 1 });
    held = null;
  };
  for (const [index, line] of lines.entries()) {
    const lineNo = index + 1;
    const opened = fenceOf(line);
    if (fence !== null) {
      if (opened === fence) fence = null;
      if (held !== null) held.lines.push(line);
      continue;
    }
    if (opened !== null) {
      fence = opened;
      if (held !== null) held.lines.push(line);
      continue;
    }
    if (line.startsWith('#')) {
      close();
      continue;
    }
    const start = itemStart(line);
    if (start !== null) {
      close();
      held = { form: 'item', lines: [start], lineStart: lineNo };
      continue;
    }
    if (line.trim() === '') {
      // A blank line ends a paragraph and is kept inside an item, whose continuation may follow it.
      if (held !== null && held.form === 'paragraph') close();
      else if (held !== null) held.lines.push('');
      continue;
    }
    if (held === null) {
      held = { form: 'paragraph', lines: [line], lineStart: lineNo };
      continue;
    }
    held.lines.push(held.form === 'item' && line.startsWith('  ') ? line.trim() : line);
  }
  close();
  return blocks;
}

/** The text of a block as Markdown renders it, with its first bold run marked so the term can be taken. */
function rendered(text: string): string {
  return Bun.markdown.render(text, {
    strong: (children: string) => `${OPEN}${children}${CLOSE}`,
  });
}

/** The text after a term and the mark that follows it: a dash in a list item, a colon in a paragraph. */
function stripMark(text: string, marks: readonly string[]): string {
  let rest = text.replace(/^\s+/u, '');
  for (const mark of marks) {
    if (rest.startsWith(mark)) {
      rest = rest.slice(mark.length).replace(/^\s+/u, '');
      break;
    }
  }
  return rest.trim();
}

/** The synonyms and the code names a definition states, and the definition without them. */
function partsOf(text: string): { definition: string; synonyms: string[]; code: string[] } {
  const synonyms: string[] = [];
  const code: string[] = [];
  const kept: string[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    const cut = trimmed.indexOf(':');
    const label = (cut < 0 ? trimmed : trimmed.slice(0, cut)).toLowerCase();
    const rest = cut < 0 ? '' : trimmed.slice(cut + 1).trim();
    if (label === 'also called' || label === 'synonyms') {
      synonyms.push(...rest.split(',').map((one) => one.trim()).filter((one) => one !== ''));
      continue;
    }
    if (label === 'in code' || label === 'code') {
      code.push(...rest.split(',').map((one) => one.trim()).filter((one) => one !== ''));
      continue;
    }
    kept.push(line);
  }
  return { definition: kept.join('\n').trim(), synonyms, code };
}

/** The term one block states, or undefined when the block does not open with a bold term. */
function termOf(block: Block): Term | undefined {
  const marked = rendered(block.text);
  const open = marked.indexOf(OPEN);
  const closeAt = marked.indexOf(CLOSE, open + OPEN.length);
  if (open < 0 || closeAt < 0) return undefined;
  // The bold run must open the block: a term is the word the block states first, never one it mentions later.
  if (marked.slice(0, open).trim() !== '') return undefined;
  const name = marked.slice(open + OPEN.length, closeAt).replace(/[*_`]/gu, '').trim();
  if (name === '') return undefined;
  let rest = marked.slice(closeAt + CLOSE.length);
  // A list item separates its term with a dash, a paragraph with a colon; a bold run followed by neither is text.
  // A paragraph's label may carry a place after the term — `**Wiki** (`src/product-wiki/`):` — so the colon that
  // ends the label is looked for, and a label long enough to be a sentence is no term.
  if (block.form === 'paragraph') {
    const colon = rest.indexOf(':');
    if (colon < 0 || colon > 80 || rest.slice(0, colon).includes('\n')) return undefined;
    rest = rest.slice(colon + 1);
  }
  const parts = partsOf(stripMark(rest, block.form === 'item' ? ['\u2014', '\u2013', ':', '-'] : []));
  return { name, definition: parts.definition, synonyms: parts.synonyms, code: parts.code, lineStart: block.lineStart, lineEnd: block.lineEnd };
}

/** The terms one glossary document states. */
function termsOf(text: string): Term[] {
  const terms: Term[] = [];
  for (const block of blocksOf(text)) {
    const term = termOf(block);
    if (term !== undefined) terms.push(term);
  }
  return terms;
}

/** The unit's inputs: the pattern the host names for the kind's documents. */
interface GlossaryInputs {
  readonly pattern?: unknown;
  readonly keys?: readonly { path: string }[];
  readonly paths?: readonly string[];
  readonly edgeOutputs?: readonly { kind: string }[];
  readonly companionSelection?: string;
  readonly vertexSelection?: string;
  readonly incompleteFiles?: boolean;
}

/** The pattern the plugin reads when the host names none: a glossary document in any folder. */
const DEFAULT_PATTERN = '**/glossary*.md';

/** The maximum number of file-content reads in flight. */
const CONTENT_READ_CONCURRENCY = 8;

type GlossarySource = { readonly repository: string; readonly path: string; readonly text: string };

function locationOf(file: GraphVertex): Omit<GlossarySource, 'text'> {
  return { repository: String(file.keyEdges?.['code.file-repository']?.key['name'] ?? ''), path: String(file.key['path'] ?? '') };
}

function sourceKey({ repository, path }: Omit<GlossarySource, 'text'>): string {
  return JSON.stringify([repository, path]);
}

async function scanFiles(
  files: readonly GraphVertex[], context: ExtractContext, note: string,
  problems: NonNullable<UnitResult['problems']>[number][],
  scan: (file: GraphVertex, source: GlossarySource) => Promise<void>,
): Promise<void> {
  const blobs = await graphFileBlobs(context.graph, files);
  let done = 0;
  for (let offset = 0; offset < files.length; offset += CONTENT_READ_CONCURRENCY) {
    const batch = files.slice(offset, offset + CONTENT_READ_CONCURRENCY);
    const reads = await Promise.all(batch.map(async (file, index) => {
      context.signal.throwIfAborted();
      const blob = blobs[offset + index];
      const location = locationOf(file);
      if (typeof blob !== 'string' || blob === '') {
        problems.push({ ...location, line: 1, message: 'the graph states no source blob' });
        return;
      }
      try {
        const read = await context.read({ repository: location.repository, blob });
        if (!read.binary) return { ...location, text: read.text };
      } catch (error) {
        context.signal.throwIfAborted();
        problems.push({ ...location, line: 1, message: error instanceof Error ? error.message : String(error) });
      }
    }));
    for (const [index, source] of reads.entries()) {
      if (source !== undefined) await scan(batch[index]!, source);
    }
    done += batch.length;
    if (done % 64 === 0 || done === files.length) context.progress(done, files.length, note);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
}

const USAGE_KIND = 'doc.term-usage';
const USAGE_PARTITION_BYTES = 48 * 1024;

export async function planOutput(unit: Unit, context: ExtractContext, cursor?: string) {
  const { paths } = (unit.inputs ?? {}) as GlossaryInputs;
  const files = (await context.graph.files('**/*')).filter(file => fileInOutputScope(locationOf(file).path, paths));
  return await planFileOutput(files, context.graph, USAGE_PARTITION_BYTES, cursor);
}

export async function extract(unit: Unit, context: ExtractContext): Promise<UnitResult> {
  const inputs = (unit.inputs ?? {}) as GlossaryInputs;
  const usageOutput = unit.kind === 'code.file';
  if (usageOutput && inputs.edgeOutputs !== undefined && !inputs.edgeOutputs.some(edge => edge.kind === USAGE_KIND)) {
    return { end: { state: 'complete' } };
  }
  const pattern = typeof inputs.pattern === 'string' ? inputs.pattern : DEFAULT_PATTERN;
  const files = await context.graph.files(pattern);
  const problems: NonNullable<UnitResult['problems']>[number][] = [];
  const definitions = new Map<string, { file: GraphVertex; source: GlossarySource; terms: Term[] }>();
  await scanFiles(files, context, 'reading glossary definitions', problems, async (file, source) => {
    definitions.set(sourceKey(source), { file, source, terms: termsOf(source.text) });
  });

  const vertices: VertexResult[] = [];
  const edges: EdgeResult[] = [];
  const blobs = new Map<string, VertexResult>();
  const selectedTerm = inputs.companionSelection ?? inputs.vertexSelection;
  const declared: { key: string; term: Term; ref: EdgeResult['from']; evidence: Evidence; match: ReturnType<typeof usageMatcher> }[] = [];
  for (const [key, { file, source, terms }] of definitions) {
    const selected = terms.filter(term => selectedTerm === undefined || selectedTerm === `${TERM_KIND}:${term.name}`);
    if (selected.length === 0 || (!usageOutput && !fileInOutputScope(source.path, inputs.paths))) continue;
    const digest = createHash('sha256').update(source.text).digest('hex');
    const blob = { kind: 'code.blob', key: { digest } };
    if (!usageOutput) {
      blobs.set(digest, { ...blob, values: { content: source.text } });
      edges.push({ kind: 'code.blob-about', from: blob, to: file });
    }
    for (const term of selected) {
      const ref = { kind: TERM_KIND, key: { name: term.name } };
      const evidence = { target: blob, digest, path: source.path, lineStart: term.lineStart, lineEnd: term.lineEnd };
      if (usageOutput) declared.push({ key, term, ref, evidence, match: usageMatcher(term) });
      else vertices.push({ ...ref, values: { definition: term.definition, synonyms: term.synonyms, code: term.code }, evidence });
    }
  }

  if (declared.length > 0) {
    const paths = inputs.keys === undefined ? undefined : new Set(inputs.keys.map(key => key.path));
    const inPartition = (file: GraphVertex): boolean => {
      const { path } = locationOf(file);
      return (paths === undefined || paths.has(path)) && fileInOutputScope(path, inputs.paths);
    };
    const ranges = new Map<string, Map<string, Term[]>>();
    for (const { key, term } of declared) {
      const byFile = ranges.get(term.name) ?? new Map<string, Term[]>();
      byFile.set(key, [...(byFile.get(key) ?? []), term]);
      ranges.set(term.name, byFile);
    }
    let yieldAt = performance.now() + 100;
    const scan = async (file: GraphVertex, source: GlossarySource): Promise<void> => {
      const key = sourceKey(source);
      const lineStarts = lineStartsOf(source.text);
      for (const { term, ref, evidence, match } of declared) {
        const definitions = ranges.get(term.name)?.get(key) ?? [];
        for (const usage of match({ ...source, lineStarts, definitions })) {
          edges.push({ kind: USAGE_KIND, from: ref, to: file, discriminator: String(usage.lineStart),
            values: { line_start: usage.lineStart, line_end: usage.lineEnd, count: usage.count }, evidence });
        }
        if (performance.now() >= yieldAt) {
          context.signal.throwIfAborted();
          await new Promise<void>(resolve => setImmediate(resolve));
          yieldAt = performance.now() + 100;
        }
      }
    };
    const definitionFiles = new Set(files.map(file => sourceKey(locationOf(file))));
    for (const { file, source } of definitions.values()) if (inPartition(file)) await scan(file, source);
    const sources = (await context.graph.files('**/*', paths === undefined ? undefined : [...paths])).filter(file => inPartition(file) && !definitionFiles.has(sourceKey(locationOf(file))));
    await scanFiles(sources, context, 'finding glossary usages', problems, scan);
  }
  const partial = problems.length > 0 || inputs.incompleteFiles || inputs.paths !== undefined || selectedTerm !== undefined;
  return { vertices: [...blobs.values(), ...vertices], edges, problems,
    end: partial ? { state: 'partial', cause: 'the read covers only part of the glossary' } : { state: 'complete' } };
}
