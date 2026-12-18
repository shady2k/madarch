import { isRepositoryPath } from './facts.js';
import { visibleSourcePath } from '../knowledge/product-pinned-source.js';
import { byCodePoint } from '../model/order.js';
import { canonicalJson } from '../model/canonical.js';
import type { AgentSourceReads } from '../plugin/agent-source.js';
import type { SnapshotEntry, SnapshotReader } from '../plugin/repository-snapshot.js';

const OUTPUT_BYTES = 50_000;
const OUTPUT_LINES = 2_500;
const POSIX_QUOTE = (word: string) => "'" + word.replaceAll("'", "'\\''") + "'";

class Output {
  private readonly lines: string[] = [];
  private bytes = 0;
  diagnostic?: string;

  append(...lines: string[]): boolean {
    const bytes = lines.reduce((total, line) => total + Buffer.byteLength(line) + 1, 0);
    if (this.bytes + bytes > OUTPUT_BYTES || this.lines.length + lines.length > OUTPUT_LINES) return false;
    this.bytes += bytes;
    this.lines.push(...lines);
    return true;
  }

  result() {
    return { text: this.lines.map(line => line + '\n').join(''), diagnostic: this.diagnostic };
  }
}

/** Keep a source line intact across pages, except when that line alone exceeds the command budget. */
function displayLine(prefix: string, text: string, header: string): string {
  const line = prefix + text;
  return Buffer.byteLength(line) + Buffer.byteLength(header) + 2 <= OUTPUT_BYTES
    ? line : prefix + '[line omitted: exceeds the output limit]';
}

export class PathReadRefusal extends Error {
  constructor(readonly field: string, message: string, readonly invalid = false) { super(message); }
}

interface PinnedFile {
  readonly path: string;
  readonly reader: SnapshotReader;
  readonly entry: SnapshotEntry;
}

interface CatRequest {
  readonly path: string;
  readonly first: number;
  readonly last?: number;
  readonly file: PinnedFile;
  readonly field: string;
}

interface Citation {
  readonly target: object;
  readonly source?: object;
  readonly path: string;
  readonly commit?: string;
  readonly digest: string;
}

interface ReadRange {
  readonly first: number;
  readonly last: number;
  readonly bytes: number;
}

function hasControls(text: string): boolean {
  for (const point of text) if (point <= '\x1f' || point === '\x7f') return true;
  return false;
}

function pathOf(input: string, field: string, directory = false): string {
  const path = directory && input.endsWith('/') ? input.slice(0, -1) : input;
  if (directory && (path === '.' || input === '')) return '';
  if (!isRepositoryPath(path) || path.startsWith('./') || path.includes('\\') || hasControls(path)) {
    throw new PathReadRefusal(field, `Use a repository-relative path, received ${JSON.stringify(input)}.`, true);
  }
  return path;
}

function decimal(value: string): boolean {
  return value !== '' && [...value].every(point => point >= '0' && point <= '9');
}

function rangeOf(input: string, field: string): { path: string; first: number; last?: number } {
  const boundary = input.lastIndexOf(':');
  const [start = '', end, ...extra] = input.slice(boundary + 1).split('-');
  if (boundary < 0 || !decimal(start) || end !== undefined && !decimal(end) || extra.length > 0) {
    return { path: pathOf(input, field), first: 1 };
  }
  const first = Number(start);
  const last = end === undefined ? undefined : Number(end);
  if (!Number.isSafeInteger(first) || first < 1 || last !== undefined && (!Number.isSafeInteger(last) || last < first)) {
    throw new PathReadRefusal(field, `Use an inclusive one-based line range in ${JSON.stringify(input)}.`, true);
  }
  return { path: pathOf(input.slice(0, boundary), field), first, last };
}

function under(path: string, scope: string): boolean {
  return scope === '' || path === scope || path.startsWith(scope + '/');
}

export function attemptPaths(
  source: AgentSourceReads | undefined,
  permitsPath: ((path: string) => boolean) | undefined,
  cite: (file: PinnedFile, range: ReadRange, forSubmission?: boolean, tx?: import('../history-types.js').OuterTransaction) => Promise<Citation | undefined>,
) {
  let files: Promise<ReadonlyMap<string, PinnedFile>> | undefined;
  const evidenceFiles = new Map<PinnedFile, { lines: readonly string[]; citation?: Promise<Citation | undefined> }>();
  function inventory() {
    files ??= (async () => {
      if (source === undefined) return new Map();
      const repositories = source.identity.linked;
      const readers = await Promise.all(repositories.map(repository => source.snapshots.open(repository)));
      const entries = new Map<string, PinnedFile>();
      for (const reader of readers) {
        const prefix = readers.length === 1 ? '' : reader.repository + '/';
        for (const entry of reader.entries()) {
          if (entry.form !== 'blob' || hasControls(entry.path) ||
              !visibleSourcePath(entry.path, source.exclusions) || permitsPath?.(entry.path) === false) continue;
          const path = prefix + entry.path;
          entries.set(path, { path, reader, entry });
        }
      }
      return new Map([...entries].sort(([a], [b]) => byCodePoint(a, b)));
    })().catch(error => { files = undefined; throw error; });
    return files;
  }

  async function selection(input: string | undefined) {
    const scope = input === undefined ? '' : pathOf(input, '/path', true);
    const entries = [...(await inventory()).values()].filter(file => under(file.path, scope));
    if (scope !== '' && entries.length === 0) {
      throw new PathReadRefusal('/path', `Path ${JSON.stringify(input)} is unavailable in this attempt.`);
    }
    return { scope, entries };
  }

  return {
    inventory,
    async verifiesCitation(evidence: import('../plugin/protocol.js').PluginEvidence, tx: import('../history-types.js').OuterTransaction) {
      if (evidence.path === undefined || evidence.lineStart === undefined || evidence.lineEnd === undefined) return false;
      const range = { first: evidence.lineStart, last: evidence.lineEnd, bytes: 0 };
      for (const file of (await inventory()).values()) {
        if (file.entry.path !== evidence.path && file.path !== evidence.path) continue;
        const held = await cite(file, range, true, tx);
        if (held !== undefined && held.commit === evidence.commit && held.digest === evidence.digest &&
            canonicalJson(held.target) === canonicalJson(evidence.target) &&
            (held.source === undefined
              ? evidence.source === undefined
              : evidence.source !== undefined && canonicalJson(held.source) === canonicalJson(evidence.source))) return true;
      }
      return false;
    },
    async evidence(locator: { path: string; lineStart: number; lineEnd: number; quote: string }) {
      const path = pathOf(locator.path, '/evidence/path');
      const file = (await inventory()).get(path);
      if (file === undefined) throw new PathReadRefusal('/evidence/path', 'The path is unavailable in this attempt.');
      let evidenceFile = evidenceFiles.get(file);
      if (evidenceFile === undefined) {
        const [bytes] = await file.reader.readBlobs([file.entry.path]);
        let content: string;
        try { content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
        catch { throw new PathReadRefusal('/evidence/path', 'The pinned blob is not UTF-8 text.'); }
        if (content.includes('\0')) throw new PathReadRefusal('/evidence/path', 'The pinned blob is binary.');
        const lines = content === '' ? [] : (content.endsWith('\n') ? content.slice(0, -1) : content).split('\n');
        evidenceFile = { lines };
        evidenceFiles.set(file, evidenceFile);
      }
      const { lines } = evidenceFile;
      if (locator.lineEnd > lines.length ||
          lines.slice(locator.lineStart - 1, locator.lineEnd).join('\n') !== locator.quote) {
        throw new PathReadRefusal('/evidence/quote', 'Use the exact raw text of the selected inclusive line range.');
      }
      const citation = await (evidenceFile.citation ??= cite(file, {
        first: locator.lineStart, last: locator.lineEnd, bytes: Buffer.byteLength(locator.quote),
      }, true));
      if (citation === undefined) throw new PathReadRefusal('/evidence/path', 'The pinned path has no usable graph evidence.');
      return { ...citation, lineStart: locator.lineStart, lineEnd: locator.lineEnd };
    },
    async ls(input: string | undefined, type: string | undefined) {
      const { scope, entries } = await selection(input);
      const rows = new Set<string>();
      const start = scope === '' ? 0 : scope.length + 1;
      const extension = (type?.startsWith('.') ? type.slice(1) : type)?.toLowerCase();
      for (const { path } of entries) {
        if (extension !== undefined && !path.toLowerCase().endsWith('.' + extension)) continue;
        const boundary = path.indexOf('/', start);
        rows.add(boundary < 0 ? path : path.slice(0, boundary + 1));
      }
      const output = new Output();
      for (const row of rows) {
        if (output.append(row)) continue;
        output.diagnostic = `Listing truncated before ${JSON.stringify(row)}. Narrow the path with madarch ls <directory> or --type <extension>.`;
        break;
      }
      return output.result();
    },

    async cat(inputs: readonly string[]) {
      const visible = await inventory();
      const requests = inputs.map((input, index): CatRequest => {
        const field = `/paths/${index}`;
        // An exact file name wins if it happens to end in a colon and digits.
        const range = visible.has(input) ? { path: input, first: 1 } : rangeOf(input, field);
        const file = visible.get(range.path);
        if (file === undefined) throw new PathReadRefusal(field, `File ${JSON.stringify(range.path)} is unavailable in this attempt.`);
        return { ...range, file, field };
      });
      const groups = new Map<SnapshotReader, CatRequest[]>();
      for (const request of requests) {
        const { reader } = request.file;
        const group = groups.get(reader) ?? [];
        group.push(request);
        groups.set(reader, group);
      }
      const blobs = new Map<PinnedFile, Buffer>();
      await Promise.all([...groups].map(async ([reader, group]) => {
        const files = [...new Set(group.map(request => request.file))];
        const contents = await reader.readBlobs(files.map(file => file.entry.path));
        files.forEach((file, index) => blobs.set(file, contents[index]!));
      }));
      const output = new Output();
      const read: { path: string; first: number; last: number; evidenceBase?: Citation }[] = [];
      for (const [index, { path, file, field, first, last }] of requests.entries()) {
        let text: string;
        try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(blobs.get(file)!); }
        catch { throw new PathReadRefusal(field, `File ${JSON.stringify(path)} is not UTF-8 text.`); }
        if (text.includes('\0')) throw new PathReadRefusal(field, `File ${JSON.stringify(path)} is binary.`);
        const lines = text === '' ? [] : (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
        if (first > Math.max(lines.length, 1)) {
          throw new PathReadRefusal(field, `File ${JSON.stringify(path)} has ${lines.length} lines. Choose a line within the file.`, true);
        }
        const to = Math.min(last ?? lines.length, lines.length);
        const header = `==> ${path} <==`;
        let line = first;
        let bytes = 0;
        if (to === 0) {
          if (!output.append(header)) {
            output.diagnostic = `Continue with madarch cat -- ${inputs.slice(index).map(POSIX_QUOTE).join(' ')}`;
            break;
          }
        }
        for (; line <= to; line++) {
          const row = displayLine(`${line}: `, lines[line - 1]!, header);
          if (!output.append(...(line === first ? [header, row] : [row]))) break;
          bytes += Buffer.byteLength(row) + 1;
        }
        if (line > first) {
          const evidenceBase = await cite(file, { first, last: line - 1, bytes });
          read.push({ path, first, last: line - 1, evidenceBase });
        }
        if (line <= to) {
          const next = [`${path}:${line}-${to}`, ...inputs.slice(index + 1)];
          output.diagnostic = `Continue at ${path} line ${line} with madarch cat -- ${next.map(POSIX_QUOTE).join(' ')}`;
          break;
        }
      }
      return { ...output.result(), files: read };
    },

    async grep(text: string, input: string | undefined, from: string | undefined) {
      const { entries } = await selection(input);
      const resume = from === undefined ? undefined : rangeOf(from, '/from');
      if (resume !== undefined && (resume.path === from || resume.last !== undefined || !entries.some(file => file.path === resume.path))) {
        throw new PathReadRefusal('/from', 'Use a visible file and line within the search path (path:line).', true);
      }
      const remaining = resume === undefined ? entries : entries.filter(file => byCodePoint(file.path, resume.path) >= 0);
      const groups = new Map<SnapshotReader, PinnedFile[]>();
      for (const file of remaining) {
        const group = groups.get(file.reader) ?? [];
        group.push(file);
        groups.set(file.reader, group);
      }
      const output = new Output();
      for (const [reader, group] of groups) {
        const matches = await reader.grep(group.map(file => file.entry.path), text);
        for (const file of group) {
          const header = `==> ${file.path} <==`;
          let began = false;
          const start = resume !== undefined && file.path === resume.path ? resume.first : 1;
          for (const row of matches.get(file.entry.path) ?? []) {
            if (row.line < start) continue;
            const displayed = displayLine(`${file.path}:${row.line}:`, row.text, header);
            if (!output.append(...(began ? [displayed] : [header, displayed]))) {
              const args = [text, ...(input === undefined ? [] : [input])].map(POSIX_QUOTE).join(' ');
              output.diagnostic = `Continue at ${file.path} line ${row.line} with madarch grep --from ${POSIX_QUOTE(`${file.path}:${row.line}`)} -- ${args}`;
              return output.result();
            }
            began = true;
          }
        }
      }
      return output.result();
    },

    show(kind: string, description: string | undefined, rows: readonly string[]) {
      const output = new Output();
      output.append(kind);
      if (description !== undefined) {
        for (const line of description.replaceAll('\r\n', '\n').split('\n')) {
          if (!output.append(displayLine('', line, kind))) { output.diagnostic = 'Kind description truncated.'; break; }
        }
      }
      for (const row of rows) {
        if (output.append(displayLine('', row, kind))) continue;
        output.diagnostic = 'Kind context truncated.';
        break;
      }
      return output.result();
    },
  };
}
