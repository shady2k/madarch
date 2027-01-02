export interface GraphTextContinuation {
  readonly lineStart: number;
  readonly columnStart?: number;
}

export interface FileSourceResponse {
  readonly status: "found" | "missing" | "binary" | "too_large";
  readonly id?: string;
  readonly path?: string;
  readonly language?: string | null;
  readonly bytes?: number;
  readonly limitBytes?: number;
  readonly commitSha?: string;
  readonly digest?: string;
  readonly reason?: string;
  readonly lineStart?: number;
  readonly lineEnd?: number | null;
  readonly totalLines?: number;
  readonly text?: string;
  readonly truncated?: boolean;
  readonly continuation?: GraphTextContinuation;
}

export interface CodeLine {
  readonly number: number;
  readonly text: string;
}

export const INITIAL_LINE_BATCH = 100;
export const MAX_RENDERED_LINES = 1000;
export const MAX_RENDERED_CHARS = 512 * 1024;

export interface FileTextState {
  readonly status: "loading" | "ready" | "empty" | "binary" | "too_large" | "error";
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
  readonly commitSha?: string | undefined;
  readonly revisionChanged?: boolean | undefined;
  readonly bytes?: number | undefined;
  readonly limitBytes?: number | undefined;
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

export function parseFileSourceRequest(
  id: string,
  continuation?: GraphTextContinuation,
): { readonly id: string; readonly lineStart: number; readonly lineEnd?: number; readonly columnStart?: number } {
  if (!continuation) return { id, lineStart: 1, lineEnd: INITIAL_LINE_BATCH };
  const base = { id, lineStart: continuation.lineStart, lineEnd: continuation.lineStart + INITIAL_LINE_BATCH - 1 };
  return continuation.columnStart !== undefined && continuation.columnStart > 1
    ? { ...base, columnStart: continuation.columnStart }
    : base;
}

function splitChunkLines(text: string, hasLineRange: boolean): string[] {
  if (text.length === 0) return hasLineRange ? [""] : [];
  return text.split("\n");
}

function totalCharCount(lines: readonly CodeLine[]): number {
  let chars = 0;
  for (const line of lines) chars += line.text.length;
  return chars;
}

function revisionMismatch(current: FileTextState, response: FileSourceResponse): boolean {
  return Boolean(
    current.lines.length > 0 &&
    current.commitSha &&
    typeof response.commitSha === "string" &&
    response.commitSha.length > 0 &&
    current.commitSha.toLowerCase() !== response.commitSha.toLowerCase(),
  );
}

function resetForRevision(current: FileTextState, commitSha: string | undefined): FileTextState {
  return {
    ...createLoadingState(current.requestKey),
    revisionChanged: true,
    ...(commitSha ? { commitSha } : {}),
  };
}

function nonFoundMeta(response: FileSourceResponse) {
  return {
    ...(response.path ? { path: response.path } : {}),
    ...(typeof response.commitSha === "string" ? { commitSha: response.commitSha } : {}),
    ...(typeof response.bytes === "number" ? { bytes: response.bytes } : {}),
    ...(typeof response.limitBytes === "number" ? { limitBytes: response.limitBytes } : {}),
  };
}

function nonFoundStatus(status: FileSourceResponse["status"]): "binary" | "too_large" | "empty" {
  return status === "binary" || status === "too_large" ? status : "empty";
}

function nonFoundState(current: FileTextState, response: FileSourceResponse): FileTextState {
  if (revisionMismatch(current, response)) return resetForRevision(current, response.commitSha);
  if (current.lines.length > 0) return { ...current, loadingMore: false, truncated: false, continuation: undefined };
  return {
    ...current,
    status: nonFoundStatus(response.status),
    loadingMore: false,
    truncated: false,
    continuation: undefined,
    ...nonFoundMeta(response),
  };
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

function startLineFor(current: FileTextState, response: FileSourceResponse, requested?: GraphTextContinuation): number {
  if (response.lineStart !== undefined) return response.lineStart;
  if (requested?.lineStart !== undefined) return requested.lineStart;
  const tail = current.lines[current.lines.length - 1];
  return tail ? tail.number + 1 : 1;
}

function keepString(existing: string | undefined, incoming: string | null | undefined): string | undefined {
  return existing ?? (typeof incoming === "string" && incoming ? incoming : undefined);
}

function pageBase(current: FileTextState, response: FileSourceResponse) {
  const hasMore = response.truncated === true && response.continuation !== undefined;
  const totalLines = typeof response.totalLines === "number" ? response.totalLines : current.totalLines;
  return {
    ...current,
    loadingMore: false,
    loadMoreError: false,
    truncated: hasMore,
    continuation: hasMore ? response.continuation : undefined,
    path: keepString(current.path, response.path),
    language: keepString(current.language, response.language),
    commitSha: keepString(current.commitSha, response.commitSha),
    totalLines,
  };
}

function mergeFoundChunk(
  current: FileTextState,
  response: FileSourceResponse,
  requested: GraphTextContinuation | undefined,
): FileTextState {
  const chunkText = typeof response.text === "string" ? response.text : "";
  const base = pageBase(current, response);
  if (response.lineEnd === null && chunkText.length === 0) {
    return { ...base, status: current.lines.length > 0 ? "ready" : "empty" };
  }
  const start = startLineFor(current, response, requested);
  const hasLineRange = typeof response.lineEnd === "number" && response.lineEnd >= start;
  const nextLines = appendChunkLines(
    current.lines,
    splitChunkLines(chunkText, hasLineRange),
    start,
    isMidLineContinuation(requested),
  );
  if (!nextLines.length && !base.truncated) return { ...base, status: "empty" };
  return { ...base, status: "ready", lines: nextLines, capped: isCapped(nextLines), revisionChanged: false };
}

export function mergeFileSourcePage(
  current: FileTextState,
  response: FileSourceResponse,
  requested: GraphTextContinuation | undefined,
): FileTextState {
  if (response.status !== "found") return nonFoundState(current, response);
  if (revisionMismatch(current, response)) return resetForRevision(current, response.commitSha);
  return mergeFoundChunk(current, response, requested);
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
  tsx: "tsx",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "jsx",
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
