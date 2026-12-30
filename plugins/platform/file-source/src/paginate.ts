export const MAX_TEXT_BYTES = 256 * 1024;
export const DEFAULT_LINES = 100;
export const MAX_BLOB_BYTES = 1024 * 1024;

export interface FileSourcePageInput {
  readonly lineStart: number;
  readonly lineEnd?: number | undefined;
  readonly columnStart?: number | undefined;
}

export interface FileSourceContinuation {
  readonly lineStart: number;
  readonly columnStart?: number;
}

export interface FileSourcePage {
  readonly lineStart: number;
  readonly lineEnd: number | null;
  readonly totalLines: number;
  readonly text: string;
  readonly truncated: boolean;
  readonly continuation?: FileSourceContinuation;
}

type PageAcc = { chunks: string[]; bytes: number; lineEnd: number | null; continuation?: FileSourceContinuation };

const byteWidth = (cp: number) => (cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4);

function boundedEnd(value: string, start: number, end: number, budget: number) {
  let offset = start;
  let bytes = 0;
  while (offset < end) {
    const width = byteWidth(value.codePointAt(offset) ?? 0);
    if (bytes + width > budget) break;
    bytes += width;
    offset += width === 4 ? 2 : 1;
  }
  return { offset, bytes };
}

function lineEndOffset(value: string, start: number, newline: number): number {
  if (newline < 0) return value.length;
  return newline > start && value[newline - 1] === "\r" ? newline - 1 : newline;
}

function appendLine(
  page: PageAcc,
  value: string,
  line: number,
  start: number,
  end: number,
  column: number,
): FileSourceContinuation | undefined {
  const separator = page.chunks.length ? 1 : 0;
  if (page.bytes + separator > MAX_TEXT_BYTES) return { lineStart: line };
  const from = Math.min(end, start + column - 1);
  const { offset, bytes } = boundedEnd(value, from, end, MAX_TEXT_BYTES - page.bytes - separator);
  if (offset > from || offset === end) {
    page.chunks.push(value.slice(from, offset));
    page.lineEnd = line;
    page.bytes += separator + bytes;
  }
  return offset < end ? { lineStart: line, columnStart: offset - start + 1 } : undefined;
}

function appendSelectedLine(
  page: PageAcc,
  value: string,
  line: number,
  start: number,
  newline: number,
  input: FileSourcePageInput,
): FileSourceContinuation | undefined {
  const end = input.lineEnd ?? input.lineStart + DEFAULT_LINES - 1;
  if (line > end) return { lineStart: line };
  const column = line === input.lineStart ? (input.columnStart ?? 1) : 1;
  return appendLine(page, value, line, start, lineEndOffset(value, start, newline), column);
}

export function paginateText(value: string, input: FileSourcePageInput): FileSourcePage {
  let start = 0;
  let totalLines = 0;
  const page: PageAcc = { chunks: [], bytes: 0, lineEnd: null };
  while (start <= value.length) {
    const newline = value.indexOf("\n", start);
    const line = ++totalLines;
    if (!page.continuation && line >= input.lineStart) {
      const next = appendSelectedLine(page, value, line, start, newline, input);
      if (next) page.continuation = next;
    }
    if (newline < 0) break;
    start = newline + 1;
  }
  return {
    lineStart: input.lineStart,
    lineEnd: page.lineEnd,
    totalLines,
    text: page.chunks.join("\n"),
    truncated: page.continuation !== undefined,
    ...(page.continuation ? { continuation: page.continuation } : {}),
  };
}
