import { graphRow, graphValue, type GraphValue } from "@madarch/contract-graph";
import { actions } from "./operations.ts";
import { failedFill } from "./fill-outcome.ts";
import { Command, CommanderError } from "commander";
import {
  isWriteVersionConflict,
  localizeWriteRefusal,
  operationLocale,
  publicOperationFailure,
  listOperations,
  readOperationValidationIssues,
  type OperationValidationIssue,
  type Operations,
} from "@madarch/contract-operations";
import { addGraphCommands, formatGraph } from "./graph.ts";
import type { CliObservability, CliResult, CliRuntime, ParseSink } from "./types.ts";
import { agentGuide } from "./guide.ts";
const CLEANUP_FAILURE_METRIC = "activation.cleanup_failure";
const HELP_FOOTER = "\nStart a local server: madarch serve --no-open\nExample: madarch types --query FR --json";
const SAFE_ERRORS = new Set([
  "Operations service unavailable",
  "Cannot reach the madarch server",
  "Connection required. Run madarch connect.",
  "Invalid CLI profile. Run madarch connect again.",
  "Pairing claim failed",
  "Pairing timed out. Run madarch connect again.",
  "Pairing unavailable. Ask the server operator to enable pairing and activate a workspace.",
  "Operation not found",
  "Invalid input",
  "Invalid JSON input",
  "Operations registry stopped",
  "Aborted",
  "CLI plugin stopped",
]);
function toProblems(issues: readonly OperationValidationIssue[]) {
  return issues.map((issue) => ({
    code: issue.code,
    field: issue.path,
    path: issue.path,
    reason: issue.message,
    nextAction: issue.fix,
    ...(issue.expected !== undefined && { expected: issue.expected }),
  }));
}
function isRolledBackFailure(row: Record<string, unknown>): boolean {
  return row.outcome === "unknown" || (row.outcome === "rolled_back" && !(row.dryRun === true && row.valid === true));
}
function isUnavailableItem(item: unknown): boolean {
  return Boolean(item && typeof item === "object" && (item as Record<string, unknown>).status === "unavailable");
}
function failedGraphOutcome(output: unknown): boolean {
  if (!output || typeof output !== "object" || Array.isArray(output)) return false;
  const row = output as Record<string, unknown>;
  if (isRolledBackFailure(row) || row.status === "unavailable") return true;
  return Array.isArray(row.results) && row.results.some(isUnavailableItem);
}
const ok = (output: unknown): CliResult => ({ exitCode: 0, output });
const textOk = (output: string): CliResult => ({ exitCode: 0, format: "text", output });
const fail = (error: string, issues?: readonly OperationValidationIssue[]): CliResult => ({
  exitCode: 1,
  output: {
    error,
    ...(issues?.length && { issues, problems: toProblems(issues) }),
  },
});
function validationError(issues: readonly OperationValidationIssue[] | undefined): string | undefined {
  return issues?.length ? `Invalid input: ${[...new Set(issues.map((issue) => issue.message))].join("; ")}` : undefined;
}
function safeError(err: unknown, issues?: readonly OperationValidationIssue[]): string {
  return (
    validationError(issues) ?? (err instanceof Error && SAFE_ERRORS.has(err.message) ? err.message : "Operation failed")
  );
}
const safeCommand = (program: Command, arg = "status") =>
  program.commands.some((command) => command.name() === arg) ? arg : "unknown";
const logEvent = (obs: CliObservability, msg: string, fields: Readonly<Record<string, string | number | boolean>>) => {
  obs.logger(crypto.randomUUID(), crypto.randomUUID()).log(msg, fields);
};
function parseJsonInput(raw: string): GraphValue {
  try {
    return graphValue.parse(JSON.parse(raw));
  } catch {
    throw new Error("Invalid JSON input");
  }
}
function target(runtime: CliRuntime, url?: string) {
  const ops = runtime.client?.(url) ?? runtime.operations;
  if (!ops) throw new Error("Operations service unavailable");
  return ops;
}
function handleStatus(runtime: CliRuntime): CliResult {
  if (!runtime.health || !runtime.observability) return fail("Health unavailable");
  const state = runtime.health();
  const cleanupFailures = runtime.observability.metric(CLEANUP_FAILURE_METRIC);
  logEvent(runtime.observability, "cli.status", { live: state.live, ready: state.ready, cleanupFailures });
  return ok({ live: state.live, ready: state.ready, metrics: { [CLEANUP_FAILURE_METRIC]: cleanupFailures } });
}
async function handleInvoke(
  name: string,
  rawJson: string,
  ops: Pick<Operations, "invoke">,
  signal?: AbortSignal,
  locale = operationLocale(""),
): Promise<CliResult> {
  const output = localizeWriteRefusal(await ops.invoke(name, parseJsonInput(rawJson), signal), locale);
  return isWriteVersionConflict(output) || failedGraphOutcome(output) || (name === "fill.run" && failedFill(output))
    ? { exitCode: 1, output }
    : ok(output);
}
function configureIo(program: Command, sink: ParseSink): Command {
  const writeOut = (chunk: string) => (sink.out += chunk);
  const writeErr = (chunk: string) => (sink.err += chunk);
  return program.exitOverride().showHelpAfterError("(run --help for usage)").configureOutput({ writeOut, writeErr });
}
function addConnectCommands(program: Command, rt: CliRuntime, sink: ParseSink, url: () => string | undefined) {
  if (!rt.connect || !rt.mcp) return;
  const add = (name: string, description: string, adapter: "cli" | "mcp") =>
    program
      .command(name)
      .description(description)
      .option("--name <name>", "Suggested client name")
      .action(async (opts: { name?: string }) => {
        const result = opts.name ? await rt.connect?.(url(), adapter, opts.name) : await rt.connect?.(url(), adapter);
        sink.result = ok(result);
      });
  add("connect", "Pair CLI with the server", "cli");
  add("connect-mcp", "Pair the stdio MCP adapter with the server", "mcp");
}
type ListOptions = {
  query?: string;
  prefix?: string;
  type?: string;
  mode?: string;
  limit?: number;
  cursor?: string;
};
function addListCommand(program: Command, ops: () => ReturnType<typeof target>, sink: ParseSink) {
  program
    .command("list", { hidden: true })
    .description("List permitted operations (default 50, maximum 100 per page)")
    .option("--query <text>", "Search names and descriptions")
    .option("--prefix <prefix>", "Match the start of the operation name")
    .option("--type <type>", "Match the entity type or operation namespace")
    .option("--mode <mode>", "Read or write operations (read/write)")
    .option("--limit <n>", "Page size", Number)
    .option("--cursor <cursor>", "Continue with the previous page cursor and the same filters")
    .action(async (input: ListOptions) => {
      sink.result = ok(await listOperations(ops(), input));
    });
}
function addOperationCommands(
  program: Command,
  ops: () => ReturnType<typeof target>,
  sink: ParseSink,
  locale: CliRuntime["locale"],
  signal?: AbortSignal,
) {
  const add = actions(program, (result) => {
    sink.result = result;
  });
  addListCommand(program, ops, sink);
  add(
    "describe <operation>",
    "Show operation metadata",
    async (name = "") => {
      const info = await ops().describe(name);
      return info ? ok(info) : fail("Operation not found");
    },
    true,
  );
  add(
    "invoke <operation> [json]",
    "Invoke an operation with JSON",
    (name = "", raw = "{}") => handleInvoke(name, raw, ops(), signal, locale),
    true,
  );
  program
    .command("agent-guide", { hidden: true })
    .description("Print the graph reading guide")
    .action(() => {
      sink.result = textOk(agentGuide);
    });
}
function addCommands(program: Command, rt: CliRuntime, sink: ParseSink, signal?: AbortSignal) {
  program.option("--api-url <origin>", "Use the running server at this origin");
  program.option("--json", "Write JSON to stdout");
  const url = () => program.opts<{ apiUrl?: string }>().apiUrl;
  const ops = () => target(rt, url());
  const add = actions(program, (result) => {
    sink.result = result;
  });
  add("status", "Show server URL, readiness, workspace, authorization and build", async () => {
    if (!rt.status) return handleStatus(rt);
    const state = await rt.status(url());
    return { exitCode: state.live ? 0 : 1, output: state };
  });
  addOperationCommands(program, ops, sink, rt.locale, signal);
  addConnectCommands(program, rt, sink, url);
  if (rt.mcp) {
    add("mcp", "Serve newline-delimited MCP over stdio", async () => {
      await rt.mcp?.(url());
      return ok(undefined);
    });
  }
  addGraphCommands(program, async (operation, input, json) => {
    const result = await operation.call(ops(), input, signal);
    const useJson = json || Boolean(program.opts<{ json?: boolean }>().json);
    const exitCode = failedGraphOutcome(result) ? 1 : 0;
    sink.result = useJson
      ? { exitCode, output: result }
      : { exitCode, format: "text", output: formatGraph(graphRow.parse(result), operation.name) };
  });
}
const commanderResult = (error: CommanderError, sink: ParseSink) => {
  if (!error.exitCode) return textOk(sink.out.trimEnd());
  const reason = (sink.err.trim() || error.message).replace(/^error:\s*/i, "");
  return {
    exitCode: 1,
    output: {
      error: reason,
      code: "validation",
      problems: [{ code: error.code, field: "/", path: "/", reason, nextAction: "Run --help for usage." }],
    },
  };
};
function commandFailure(error: unknown, runtime: CliRuntime, command: string, sink: ParseSink): CliResult {
  if (error instanceof CommanderError) return commanderResult(error, sink);
  const publicFailure = publicOperationFailure(error, runtime.locale);
  const issues = readOperationValidationIssues(error);
  const message = publicFailure?.error ?? safeError(error, issues);
  if (runtime.observability) logEvent(runtime.observability, "cli.error", { command, error: message });
  return publicFailure
    ? {
        exitCode: 1,
        output: {
          ...publicFailure,
          ...(publicFailure.issues?.length && { problems: toProblems(publicFailure.issues) }),
        },
      }
    : fail(message, issues);
}

export async function runCli(args: readonly string[], runtime: CliRuntime, signal?: AbortSignal): Promise<CliResult> {
  if (signal?.aborted) return fail("Aborted");
  const sink: ParseSink = { out: "", err: "" };
  const program = configureIo(
    new Command()
      .name("madarch")
      .helpCommand(false)
      .description("Call operations on a running madarch server")
      .addHelpText("after", HELP_FOOTER),
    sink,
  );
  program.version(runtime.version ?? "unknown", "--version", "Show the CLI build version");
  addCommands(program, runtime, sink, signal);
  if (!args.length) args = ["status"];
  try {
    await program.parseAsync([...args], { from: "user" });
    return sink.result ?? textOk(sink.out.trimEnd());
  } catch (error) {
    return commandFailure(error, runtime, safeCommand(program, args[0]), sink);
  }
}
