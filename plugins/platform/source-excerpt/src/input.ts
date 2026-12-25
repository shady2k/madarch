import { includesSourcePath, sourceLineRange } from "@madarch/contract-source";
export function excerptInput(input: unknown) {
  const { path, commitSha, statementId, sourceId, lineStart, lineEnd, lines } = excerptRecord(input);
  if (typeof path !== "string" || !validExcerptPath(path)) throw new Error("Invalid path");
  if (typeof commitSha !== "string" || !/^[0-9a-f]{7,40}$/i.test(commitSha)) throw new Error("Invalid commitSha");
  if (typeof statementId !== "string" || typeof sourceId !== "string") throw new Error("Invalid evidence reference");
  const selected = excerptLines(lines, lineStart, lineEnd);
  return { path, commitSha: commitSha.toLowerCase(), statementId, sourceId, lines: selected };
}
function excerptRecord(input: unknown): Record<string, unknown> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("Invalid input");
  return input as Record<string, unknown>;
}
export function validExcerptPath(path: string): boolean {
  return (
    !/[\\\0*?[\]]/.test(path) &&
    path.split("/").every((part) => part && part !== "." && part !== "..") &&
    includesSourcePath(path, {})
  );
}
const lineNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
function excerptLines(lines: unknown, start: unknown, end: unknown) {
  if (lines !== undefined) return sparse(lines);
  if (start === undefined && end === undefined) return undefined;
  const range = sourceLineRange(start ?? 1, end ?? start);
  if (!range) throw new Error("Invalid line range");
  return range;
}
function sparse(lines: unknown): number[] {
  if (!Array.isArray(lines) || !lines.length || lines.length > 200 || !lines.every(lineNumber))
    throw new Error("Invalid lines");
  return [...new Set(lines)].sort((a, b) => a - b);
}
