export interface GraphTextContinuation {
  readonly lineStart: number;
  readonly columnStart?: number;
}

export interface GraphTextResponse {
  readonly status: "found" | "unknown";
  readonly id?: string;
  readonly field?: string;
  readonly lineStart?: number;
  readonly lineEnd?: number | null;
  readonly totalLines?: number;
  readonly text?: string;
  readonly truncated?: boolean;
  readonly continuation?: GraphTextContinuation;
  readonly evidence?: { readonly path?: string | null };
}

export interface CodeLine {
  readonly number: number;
  readonly text: string;
}

export const INITIAL_LINE_BATCH = 100;
export const MAX_RENDERED_LINES = 1000;
export const MAX_RENDERED_CHARS = 512 * 1024;

export interface FileTextState {
  readonly status: "loading" | "ready" | "empty" | "error";
  readonly requestKey: string;
  readonly lines: readonly CodeLine[];
  readonly totalLines?: number | undefined;
  readonly truncated: boolean;
  readonly continuation?: GraphTextContinuation | undefined;
  readonly loadingMore: boolean;
  readonly loadMoreError: boolean;
  readonly capped: boolean;
  readonly path?: string | undefined;
  readonly language?: string | undefined;
}

export function createLoadingState(requestKey: string): FileTextState {
  return {
    status: "loading",
    requestKey,
    lines: [],
    truncated: false,
    loadingMore: false,
    loadMoreError: false,
    capped: false,
  };
}

export function parseGraphTextRequest(
  id: string,
  continuation?: GraphTextContinuation,
): { readonly id: string; readonly lineStart: number; readonly lineEnd?: number; readonly columnStart?: number } {
  if (!continuation) return { id, lineStart: 1, lineEnd: INITIAL_LINE_BATCH };
  const base = { id, lineStart: continuation.lineStart, lineEnd: continuation.lineStart + INITIAL_LINE_BATCH - 1 };
  return continuation.columnStart !== undefined && continuation.columnStart > 1
    ? { ...base, columnStart: continuation.columnStart }
    : base;
}

function splitChunkLines(text: string): string[] {
  return text.length === 0 ? [] : text.split("\n");
}

function totalCharCount(lines: readonly CodeLine[]): number {
  let chars = 0;
  for (const line of lines) chars += line.text.length;
  return chars;
}

function missingPageState(current: FileTextState): FileTextState {
  if (current.lines.length > 0) return { ...current, loadingMore: false, truncated: false, continuation: undefined };
  return { ...current, status: "empty", loadingMore: false, truncated: false, continuation: undefined };
}

function resolvePath(current: FileTextState, response: GraphTextResponse): string | undefined {
  const fromEvidence = response.evidence?.path;
  if (current.path) return current.path;
  return typeof fromEvidence === "string" && fromEvidence ? fromEvidence : undefined;
}

function pushLines(target: CodeLine[], incoming: readonly string[], fromLine: number, minAfter: number): CodeLine[] {
  for (let i = 0; i < incoming.length; i += 1) {
    const lineNum = fromLine + i;
    if (lineNum > minAfter) target.push({ number: lineNum, text: incoming[i] ?? "" });
  }
  return target;
}

function appendChunkLines(
  existing: readonly CodeLine[],
  incoming: string[],
  startLine: number,
  startsMidLine: boolean,
): CodeLine[] {
  const next = [...existing];
  const tail = next[next.length - 1];
  if (startsMidLine && tail && tail.number === startLine) {
    const head = incoming.shift() ?? "";
    next[next.length - 1] = { number: tail.number, text: tail.text + head };
    return pushLines(next, incoming, startLine + 1, startLine);
  }
  return pushLines(next, incoming, startLine, tail?.number ?? 0);
}

function startLineFor(current: FileTextState, response: GraphTextResponse, requested?: GraphTextContinuation): number {
  if (response.lineStart !== undefined) return response.lineStart;
  if (requested?.lineStart !== undefined) return requested.lineStart;
  const tail = current.lines[current.lines.length - 1];
  return tail ? tail.number + 1 : 1;
}

function pageBase(current: FileTextState, response: GraphTextResponse) {
  const hasMore = response.truncated === true && response.continuation !== undefined;
  const totalLines = typeof response.totalLines === "number" ? response.totalLines : current.totalLines;
  return {
    ...current,
    loadingMore: false,
    loadMoreError: false,
    truncated: hasMore,
    continuation: hasMore ? response.continuation : undefined,
    path: resolvePath(current, response),
    totalLines,
  };
}

export function mergeGraphTextPage(
  current: FileTextState,
  response: GraphTextResponse,
  requested: GraphTextContinuation | undefined,
): FileTextState {
  if (response.status !== "found") return missingPageState(current);
  const chunkText = typeof response.text === "string" ? response.text : "";
  const base = pageBase(current, response);
  if (response.lineEnd === null && chunkText.length === 0) {
    return { ...base, status: current.lines.length > 0 ? "ready" : "empty" };
  }
  const start = startLineFor(current, response, requested);
  const nextLines = appendChunkLines(
    current.lines,
    splitChunkLines(chunkText),
    start,
    isMidLineContinuation(requested),
  );
  if (!nextLines.length && !base.truncated) return { ...base, status: "empty" };
  return { ...base, status: "ready", lines: nextLines, capped: isCapped(nextLines) };
}

export function loadedRange(lines: readonly CodeLine[]): { readonly from: number; readonly to: number } | null {
  const first = lines[0];
  const last = lines[lines.length - 1];
  if (!first || !last) return null;
  return { from: first.number, to: last.number };
}

export function isMidLineContinuation(continuation?: GraphTextContinuation): boolean {
  return continuation?.columnStart !== undefined && continuation.columnStart > 1;
}

const PATH_LANGS: Readonly<Record<string, string>> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "json",
  py: "python",
  sql: "sql",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  go: "go",
  rs: "rust",
  yml: "yaml",
  yaml: "yaml",
  css: "css",
  md: "markdown",
};

export function languageFromPath(path?: string): string | undefined {
  if (!path) return undefined;
  const dot = path.lastIndexOf(".");
  if (dot < 0 || dot === path.length - 1) return undefined;
  return PATH_LANGS[path.slice(dot + 1).toLowerCase()];
}

function isCapped(lines: readonly CodeLine[]): boolean {
  return lines.length >= MAX_RENDERED_LINES || totalCharCount(lines) >= MAX_RENDERED_CHARS;
}
