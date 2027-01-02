import type { GraphRow } from "@madarch/contract-graph";
import type { OperationValidationIssue } from "@madarch/contract-operations";
import { formatGraph } from "./graph.ts";
import type { CliResult } from "./types.ts";

export interface CliProblem {
  readonly code: string;
  readonly field: string;
  readonly path: string;
  readonly reason: string;
  readonly nextAction: string;
  readonly expected?: string;
}

export interface CliErrorBody {
  readonly code: string;
  readonly message: string;
  readonly field: string;
  readonly reason: string;
  readonly nextAction: string;
  readonly problems?: readonly CliProblem[];
  readonly details?: unknown;
}

export function toProblems(issues: readonly OperationValidationIssue[]): CliProblem[] {
  return issues.map((issue) => ({
    code: issue.code,
    field: issue.path,
    path: issue.path,
    reason: issue.message,
    nextAction: issue.fix,
    ...(issue.expected !== undefined && { expected: issue.expected }),
  }));
}

export function formatRecordText(record: Readonly<Record<string, unknown>>): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined) continue;
    if (value === null) {
      lines.push(`${key}\tnone`);
    } else if (typeof value === "object" && !Array.isArray(value)) {
      lines.push(key, ...Object.entries(value as Record<string, unknown>).map(([k, v]) => `  ${k}\t${scalarText(v)}`));
    } else if (Array.isArray(value)) {
      lines.push(`${key}\t${value.map(scalarText).join(", ")}`);
    } else {
      lines.push(`${key}\t${scalarText(value)}`);
    }
  }
  return lines.join("\n");
}

function scalarText(value: unknown): string {
  if (value === null || value === undefined) return "none";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(scalarText).join(", ");
  return Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined && entry !== null)
    .map(([k, v]) => `${k}=${scalarText(v)}`)
    .join(" ");
}

export function formatValueText(value: unknown): string {
  if (value === undefined) return "";
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) return value.map(scalarText).join("\n");
  return formatRecordText(value as Record<string, unknown>);
}

function formatProblemLines(problem: CliProblem): string[] {
  const lines = [`${problem.field}\t${problem.code}\t${problem.reason}`];
  if (problem.expected !== undefined) lines.push(`  Expected: ${problem.expected}`);
  if (problem.nextAction) lines.push(`  Next: ${problem.nextAction}`);
  return lines;
}

function isGraphTypesDetails(row: Record<string, unknown>): boolean {
  return Array.isArray(row.results) || row.status === "unavailable";
}
function formatErrorDetails(details: unknown): string | undefined {
  if (!details || typeof details !== "object" || Array.isArray(details)) return undefined;
  const row = details as Record<string, unknown>;
  if (typeof row.outcome === "string") return formatGraph(row as GraphRow, "graph.write");
  if (isGraphTypesDetails(row)) return formatGraph(row as GraphRow, "graph.types");
  return typeof row.live === "boolean" || typeof row.origin === "string" ? formatRecordText(row) : undefined;
}

export function formatErrorText(error: CliErrorBody): string {
  const detailText = formatErrorDetails(error.details);
  if (detailText) return detailText;
  const lines = [error.reason];
  if (error.problems?.length) lines.push(...error.problems.flatMap(formatProblemLines));
  if (error.nextAction) lines.push(`Next: ${error.nextAction}`);
  return lines.join("\n");
}

export function cliSuccess(data: unknown, useJson: boolean, text?: string): CliResult {
  if (useJson) return { exitCode: 0, output: { ok: true, data } };
  return { exitCode: 0, format: "text", stream: "stdout", output: text ?? formatValueText(data) };
}

export function cliError(error: CliErrorBody, useJson: boolean, text?: string): CliResult {
  if (useJson) return { exitCode: 1, output: { ok: false, error } };
  return { exitCode: 1, format: "text", stream: "stderr", output: text ?? formatErrorText(error) };
}

export function textMeta(output: string): CliResult {
  return { exitCode: 0, format: "text", stream: "stdout", output };
}

export function isRolledBackOrUnknown(output: unknown): boolean {
  if (!output || typeof output !== "object" || Array.isArray(output)) return false;
  const row = output as Record<string, unknown>;
  return row.outcome === "unknown" || (row.outcome === "rolled_back" && !(row.dryRun === true && row.valid === true));
}

function isUnavailableItem(item: unknown): boolean {
  return Boolean(item && typeof item === "object" && (item as Record<string, unknown>).status === "unavailable");
}

export function isUnavailableTypes(output: unknown): boolean {
  if (!output || typeof output !== "object" || Array.isArray(output)) return false;
  const row = output as Record<string, unknown>;
  return row.status === "unavailable" || (Array.isArray(row.results) && row.results.some(isUnavailableItem));
}

function optionalErrorExtras(opts: { problems?: readonly CliProblem[]; details?: unknown }) {
  return {
    ...(opts.problems?.length ? { problems: opts.problems } : {}),
    ...(opts.details !== undefined ? { details: opts.details } : {}),
  };
}

function errorDefaults(
  reason: string,
  opts: { message?: string; field?: string; nextAction?: string; problems?: readonly CliProblem[] },
) {
  const first = opts.problems?.[0];
  return {
    message: opts.message ?? reason,
    field: opts.field ?? (first ? first.field : "/"),
    nextAction: opts.nextAction ?? (first ? first.nextAction : "Run --help for usage."),
  };
}

export function makeErrorBody(
  code: string,
  reason: string,
  opts: {
    message?: string;
    field?: string;
    nextAction?: string;
    problems?: readonly CliProblem[];
    details?: unknown;
  } = {},
): CliErrorBody {
  return {
    code,
    reason,
    ...errorDefaults(reason, opts),
    ...optionalErrorExtras(opts),
  };
}
