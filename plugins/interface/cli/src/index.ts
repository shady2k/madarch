import { graphRow, graphValue, type GraphRow, type GraphValue } from "@madarch/contract-graph";
import { graphOperation } from "@madarch/contract-graph/operations";
import { Command, CommanderError } from "commander";
import {
  isWriteVersionConflict,
  localizeWriteRefusal,
  operationLocale,
  publicOperationFailure,
  listOperations,
  readCallerValidationIssues,
  readOperationValidationIssues,
  type OperationValidationIssue,
  type Operations,
} from "@madarch/contract-operations";
import { failedFill } from "./fill-outcome.ts";
import {
  cliError,
  cliSuccess,
  isRolledBackOrUnknown,
  isUnavailableTypes,
  makeErrorBody,
  textMeta,
  toProblems,
} from "./format.ts";
import { addGraphCommands, formatGraph } from "./graph.ts";
import { agentGuide } from "./guide.ts";
import { actions } from "./operations.ts";
import type { CliObservability, CliResult, CliRuntime, ParseSink } from "./types.ts";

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

function validationError(issues: readonly OperationValidationIssue[] | undefined): string | undefined {
  return issues?.length ? `Invalid input: ${[...new Set(issues.map((issue) => issue.message))].join("; ")}` : undefined;
}
function safeError(err: Error | undefined, issues?: readonly OperationValidationIssue[]): string {
  return validationError(issues) ?? (err && SAFE_ERRORS.has(err.message) ? err.message : "Operation failed");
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
function handleStatus(runtime: CliRuntime, useJson: boolean): CliResult {
  if (!runtime.health || !runtime.observability) {
    return cliError(
      makeErrorBody("health_unavailable", "Health unavailable", {
        nextAction: "Check the server configuration or run madarch serve.",
      }),
      useJson,
    );
  }
  const state = runtime.health();
  const cleanupFailures = runtime.observability.metric(CLEANUP_FAILURE_METRIC);
  logEvent(runtime.observability, "cli.status", { live: state.live, ready: state.ready, cleanupFailures });
  const data = { live: state.live, ready: state.ready, metrics: { [CLEANUP_FAILURE_METRIC]: cleanupFailures } };
  return state.live
    ? cliSuccess(data, useJson)
    : cliError(
        makeErrorBody("not_live", "Server is not live.", {
          nextAction: "Check the server URL or start a local server with madarch serve.",
          details: data,
        }),
        useJson,
      );
}
function writeProblemFrom(raw: GraphValue) {
  const item = graphRow.safeParse(raw).data ?? {};
  const path = typeof item.path === "string" ? item.path : "/";
  return {
    code: typeof item.code === "string" ? item.code : "write_rejected",
    field: path,
    path,
    reason: typeof item.reason === "string" ? item.reason : "The write was rejected.",
    nextAction: typeof item.nextAction === "string" ? item.nextAction : "Inspect the problem and retry the write.",
    ...(typeof item.expected === "string" ? { expected: item.expected } : {}),
  };
}
function writeFailureBody(row: GraphRow) {
  const isUnknown = row.outcome === "unknown";
  const problems = Array.isArray(row.problems) ? row.problems.map(writeProblemFrom) : undefined;
  return makeErrorBody(
    isUnknown ? "write_unknown" : "write_rolled_back",
    isUnknown ? "Write outcome is unknown." : "Write was rolled back.",
    {
      nextAction: isUnknown
        ? "Check current graph state before retrying the write."
        : "Fix the reported problems and retry the write.",
      ...(problems?.length ? { problems } : {}),
      details: row,
    },
  );
}
function graphFailureBody(name: string, output: unknown) {
  if (name === graphOperation.write.name && isRolledBackOrUnknown(output))
    return writeFailureBody(graphRow.parse(output));
  if (name === graphOperation.types.name && isUnavailableTypes(output)) {
    return makeErrorBody("type_unavailable", "Type is not registered, enabled, or visible to this caller.", {
      nextAction: "Run madarch types to list visible enabled types.",
      details: output,
    });
  }
  return undefined;
}
function formatOperationResult(name: string, output: unknown, useJson: boolean, isGraph: boolean): CliResult {
  const failure = graphFailureBody(name, output);
  if (failure) return cliError(failure, useJson, isGraph ? formatGraph(graphRow.parse(output), name) : undefined);
  if (isWriteVersionConflict(output)) {
    return cliError(
      makeErrorBody("version_conflict", "Write precondition did not match current version.", {
        nextAction: "Read the current entity, reconcile changes, and retry.",
        details: output,
      }),
      useJson,
    );
  }
  if (name === "fill.run" && failedFill(output)) {
    return cliError(
      makeErrorBody("fill_failed", "Fill run did not succeed.", {
        nextAction: "Inspect details and retry the fill run.",
        details: output,
      }),
      useJson,
    );
  }
  return cliSuccess(output, useJson, isGraph ? formatGraph(graphRow.parse(output), name) : undefined);
}
async function handleInvoke(
  name: string,
  rawJson: string,
  ops: Pick<Operations, "invoke">,
  useJson: boolean,
  signal?: AbortSignal,
  locale = operationLocale(""),
): Promise<CliResult> {
  const output = localizeWriteRefusal(await ops.invoke(name, parseJsonInput(rawJson), signal), locale);
  return formatOperationResult(name, output, useJson, false);
}
function configureIo(program: Command, sink: ParseSink): Command {
  const writeOut = (chunk: string) => (sink.out += chunk);
  const writeErr = (chunk: string) => (sink.err += chunk);
  return program.exitOverride().showHelpAfterError("(run --help for usage)").configureOutput({ writeOut, writeErr });
}
function addConnectCommands(
  program: Command,
  rt: CliRuntime,
  sink: ParseSink,
  url: () => string | undefined,
  useJson: () => boolean,
) {
  if (!rt.connect || !rt.mcp) return;
  const add = (name: string, description: string, adapter: "cli" | "mcp") =>
    program
      .command(name)
      .description(description)
      .option("--name <name>", "Suggested client name")
      .action(async (opts: { name?: string }) => {
        const result = opts.name ? await rt.connect?.(url(), adapter, opts.name) : await rt.connect?.(url(), adapter);
        sink.result = cliSuccess(result, useJson());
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
function addListCommand(
  program: Command,
  ops: () => ReturnType<typeof target>,
  sink: ParseSink,
  useJson: () => boolean,
) {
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
      sink.result = cliSuccess(await listOperations(ops(), input), useJson());
    });
}
function addDescribeAndInvoke(
  add: ReturnType<typeof actions>,
  ops: () => ReturnType<typeof target>,
  useJson: () => boolean,
  locale: CliRuntime["locale"],
  signal?: AbortSignal,
) {
  add(
    "describe <operation>",
    "Show operation metadata",
    async (name = "") => {
      const info = await ops().describe(name);
      return info
        ? cliSuccess(info, useJson())
        : cliError(
            makeErrorBody("operation_not_found", "Operation not found", {
              nextAction: "Run madarch list --json to inspect available operations.",
            }),
            useJson(),
          );
    },
    true,
  );
  add(
    "invoke <operation> [json]",
    "Invoke an operation with JSON",
    (name = "", raw = "{}") => handleInvoke(name, raw, ops(), useJson(), signal, locale),
    true,
  );
}
function addOperationCommands(
  program: Command,
  ops: () => ReturnType<typeof target>,
  sink: ParseSink,
  useJson: () => boolean,
  locale: CliRuntime["locale"],
  signal?: AbortSignal,
) {
  const add = actions(program, (result) => {
    sink.result = result;
  });
  addListCommand(program, ops, sink, useJson);
  addDescribeAndInvoke(add, ops, useJson, locale, signal);
  program
    .command("agent-guide", { hidden: true })
    .description("Print the graph reading guide")
    .action(() => {
      sink.result = textMeta(agentGuide);
    });
}
function addStatusAndMcp(
  add: ReturnType<typeof actions>,
  rt: CliRuntime,
  url: () => string | undefined,
  useJson: () => boolean,
) {
  add("status", "Show server URL, readiness, workspace, authorization and build", async () => {
    if (!rt.status) return handleStatus(rt, useJson());
    const state = await rt.status(url());
    return state.live
      ? cliSuccess(state, useJson())
      : cliError(
          makeErrorBody("not_live", "Server is not live.", {
            nextAction: "Check the server URL or start a local server with madarch serve.",
            details: state,
          }),
          useJson(),
        );
  });
  if (!rt.mcp) return;
  add("mcp", "Serve newline-delimited MCP over stdio", async () => {
    if (useJson()) {
      return cliError(
        makeErrorBody("unsupported_flag", "mcp does not support --json.", {
          field: "--json",
          nextAction: "Run madarch mcp without --json.",
        }),
        false,
      );
    }
    await rt.mcp?.(url());
    return { exitCode: 0, format: "text", stream: "stdout", output: undefined };
  });
}
function addCommands(program: Command, rt: CliRuntime, sink: ParseSink, signal?: AbortSignal) {
  program.option("--api-url <origin>", "Use the running server at this origin");
  program.option("--json", "Write JSON envelope to stdout");
  const opts = () => program.opts<{ apiUrl?: string; json?: boolean }>();
  const url = () => opts().apiUrl;
  const useJson = () => Boolean(opts().json);
  const ops = () => target(rt, url());
  const add = actions(program, (result) => {
    sink.result = result;
  });
  addStatusAndMcp(add, rt, url, useJson);
  addOperationCommands(program, ops, sink, useJson, rt.locale, signal);
  addConnectCommands(program, rt, sink, url, useJson);
  addGraphCommands(program, async (operation, input, localJson) => {
    const result = await operation.call(ops(), input, signal);
    sink.result = formatOperationResult(operation.name, result, localJson || useJson(), true);
  });
}
function errorCodeAndNext(message: string): { code: string; field: string; nextAction: string } {
  if (message === "Invalid JSON input") {
    return {
      code: "invalid_json",
      field: "/json",
      nextAction: "Pass valid JSON to madarch invoke <operation> '<json>'.",
    };
  }
  if (message === "Connection required. Run madarch connect.") {
    return { code: "connection_required", field: "/", nextAction: "Run madarch connect." };
  }
  if (message === "Operation not found") {
    return {
      code: "operation_not_found",
      field: "/",
      nextAction: "Run madarch list --json to inspect available operations.",
    };
  }
  return { code: "operation_failed", field: "/", nextAction: "Run --help for usage." };
}
function commanderResult(error: CommanderError, sink: ParseSink, useJson: boolean): CliResult {
  if (!error.exitCode) return textMeta(sink.out.trimEnd());
  const reason = (sink.err.trim() || error.message).replace(/^error:\s*/i, "");
  return cliError(
    makeErrorBody("validation", reason, {
      field: "/",
      nextAction: "Run --help for usage.",
      problems: [{ code: error.code, field: "/", path: "/", reason, nextAction: "Run --help for usage." }],
    }),
    useJson,
  );
}
function problemFieldAndNext(
  problems: ReturnType<typeof toProblems> | undefined,
  fallback: ReturnType<typeof errorCodeAndNext>,
) {
  const first = problems?.[0];
  return {
    field: first ? first.field : fallback.field,
    nextAction: first ? first.nextAction : fallback.nextAction,
  };
}
function failureEnvelope(
  publicFailure: ReturnType<typeof publicOperationFailure>,
  message: string,
  issues: readonly OperationValidationIssue[] | undefined,
) {
  const effectiveIssues = publicFailure?.issues ?? issues;
  const problems = effectiveIssues?.length ? toProblems(effectiveIssues) : undefined;
  const withProblems = problems ? { problems } : {};
  if (publicFailure) {
    return makeErrorBody(publicFailure.code, message, { ...withProblems, nextAction: "Correct the input and retry." });
  }
  const meta = errorCodeAndNext(message);
  return makeErrorBody(problems ? "validation" : meta.code, message, {
    ...problemFieldAndNext(problems, meta),
    ...withProblems,
  });
}
function commandFailure(
  error: unknown,
  runtime: CliRuntime,
  command: string,
  sink: ParseSink,
  useJson: boolean,
): CliResult {
  if (error instanceof CommanderError) return commanderResult(error, sink, useJson);
  const publicFailure = publicOperationFailure(error, runtime.locale);
  const issues = readOperationValidationIssues(error);
  const callerIssues = readCallerValidationIssues(error) ?? issues;
  const message = publicFailure?.error ?? safeError(error instanceof Error ? error : undefined, issues);
  if (runtime.observability) logEvent(runtime.observability, "cli.error", { command, error: message });
  return cliError(failureEnvelope(publicFailure, message, callerIssues), useJson);
}
function normalizeDefaultArgs(args: readonly string[]): readonly string[] {
  return !args.length || (args.length === 1 && args[0] === "--json") ? ["status", ...args] : args;
}

export async function runCli(args: readonly string[], runtime: CliRuntime, signal?: AbortSignal): Promise<CliResult> {
  const useJson = args.includes("--json");
  if (signal?.aborted) {
    return cliError(makeErrorBody("aborted", "Aborted", { nextAction: "Retry the command." }), useJson);
  }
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
  const argv = normalizeDefaultArgs(args);
  try {
    await program.parseAsync([...argv], { from: "user" });
    return sink.result ?? textMeta(sink.out.trimEnd());
  } catch (error) {
    return commandFailure(error, runtime, safeCommand(program, argv[0]), sink, useJson);
  }
}
