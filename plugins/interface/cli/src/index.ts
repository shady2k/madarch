import { failedFill } from "./fill-outcome.ts";
import { Command, CommanderError } from "commander";
import type { ExtensionPoint, Logger, Plugin, ServiceToken } from "@madarch/plugin-api";
import { operations, type Operations } from "@madarch/contract-operations";
import { addGraphCommands, formatGraph } from "./graph.ts";
import { agentGuide } from "./guide.ts";

interface CliHealth {
  readonly live: boolean;
  readonly ready: boolean;
}
interface CliObservability {
  logger(traceId: string, spanId: string): Logger;
  logs: ExtensionPoint<(entry: { message: string; fields: Readonly<Record<string, unknown>> }) => void>;
  metric(name: string): number;
}
interface CliResult {
  readonly exitCode: number;
  readonly format?: "text";
  readonly output: unknown;
}
interface CliRuntime {
  readonly health: () => CliHealth;
  readonly observability: CliObservability;
  readonly operations?: Operations;
}
interface Cli {
  run(args: readonly string[], signal?: AbortSignal): Promise<CliResult>;
}
interface CliOptions {
  readonly health: () => CliHealth;
  readonly observability: CliObservability;
}
interface ParseSink {
  result?: CliResult;
  out: string;
  err: string;
}

export const cli: ServiceToken<Cli> = { name: "cli", version: "1.0.0" };
const CLEANUP_FAILURE_METRIC = "activation.cleanup_failure";
const HELP_FOOTER = [
  "Workflow:",
  "  list -> describe -> invoke (invoke accepts JSON as its second positional argument)",
  "Examples:",
  "  madarch status",
  "  madarch list",
  "  madarch describe <operation>",
  '  madarch invoke <operation> \'{"key":"value"}\'',
].join("\n");
const SAFE_ERRORS = new Set([
  "Operations service unavailable",
  "Operation not found",
  "Invalid input",
  "Invalid JSON input",
  "Operations registry stopped",
  "Aborted",
  "CLI plugin stopped",
]);
const KNOWN_COMMANDS = new Set(["status", "list", "describe", "invoke", "ls", "grep", "show", "cat", "agent-guide"]);
const ok = (output: unknown): CliResult => ({ exitCode: 0, output });
const textOk = (output: string): CliResult => ({ exitCode: 0, format: "text", output });
const fail = (error: string): CliResult => ({ exitCode: 1, output: { error } });
const safeError = (err: unknown): string =>
  err instanceof Error && SAFE_ERRORS.has(err.message) ? err.message : "Operation failed";
const safeCommand = (arg?: string): string => (arg && KNOWN_COMMANDS.has(arg) ? arg : arg ? "unknown" : "status");
const logEvent = (obs: CliObservability, msg: string, fields: Readonly<Record<string, unknown>>) => {
  obs.logger(crypto.randomUUID(), crypto.randomUUID()).log(msg, fields);
};
function parseJsonInput(raw: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false, error: "Invalid JSON input" };
  }
}
function requireOps(runtime: CliRuntime): Operations {
  if (!runtime.operations) throw new Error("Operations service unavailable");
  return runtime.operations;
}
function handleStatus(runtime: CliRuntime): CliResult {
  const state = runtime.health();
  const cleanupFailures = runtime.observability.metric(CLEANUP_FAILURE_METRIC);
  logEvent(runtime.observability, "cli.status", { live: state.live, ready: state.ready, cleanupFailures });
  return ok({ live: state.live, ready: state.ready, metrics: { [CLEANUP_FAILURE_METRIC]: cleanupFailures } });
}
async function handleInvoke(name: string, rawJson: string, ops: Operations, signal?: AbortSignal): Promise<CliResult> {
  const parsed = parseJsonInput(rawJson);
  if (!parsed.ok) return fail(parsed.error);
  const output = await ops.invoke(name, parsed.value, signal);
  return name === "fill.run" && failedFill(output) ? { exitCode: 1, output } : ok(output);
}
function configureIo(program: Command, sink: ParseSink): Command {
  const writeOut = (chunk: string) => (sink.out += chunk);
  const writeErr = (chunk: string) => (sink.err += chunk);
  return program.exitOverride().showHelpAfterError("(run --help for usage)").configureOutput({ writeOut, writeErr });
}
function addAgentCommands(program: Command, runtime: CliRuntime, sink: ParseSink, signal?: AbortSignal) {
  addGraphCommands(program, async (name, input, json) => {
    const result = await requireOps(runtime).invoke(name, input, signal);
    sink.result = json ? ok(result) : textOk(formatGraph(result));
  });
  program
    .command("agent-guide")
    .description("Print the graph reading guide")
    .action(() => {
      sink.result = textOk(agentGuide);
    });
}
function buildProgram(runtime: CliRuntime, sink: ParseSink, signal?: AbortSignal): Command {
  const desc = "Inspect host health and call operations via list -> describe -> invoke";
  const program = configureIo(new Command().name("madarch").description(desc).addHelpText("after", HELP_FOOTER), sink);
  program
    .command("status", { isDefault: true })
    .description("Show liveness, readiness, and cleanup failure count")
    .action(() => {
      sink.result = handleStatus(runtime);
    });
  program
    .command("list")
    .description("List visible operation names")
    .action(() => {
      sink.result = ok(requireOps(runtime).list());
    });
  program
    .command("describe")
    .description("Show public metadata for one operation")
    .argument("<operation>", "Operation name from list")
    .action((name: string) => {
      const info = requireOps(runtime).describe(name);
      sink.result = info ? ok(info) : fail("Operation not found");
    });
  program
    .command("invoke")
    .description("Invoke an operation with a JSON input object")
    .argument("<operation>", "Operation name from list")
    .argument("[json]", "JSON input passed to the operation", "{}")
    .action(async (name: string, rawJson: string) => {
      sink.result = await handleInvoke(name, rawJson, requireOps(runtime), signal);
    });
  addAgentCommands(program, runtime, sink, signal);
  return program;
}
function mapCommanderError(error: CommanderError, sink: ParseSink): CliResult {
  if (error.exitCode === 0) return textOk(sink.out.trimEnd());
  return fail((sink.err.trim() || error.message).replace(/^error:\s*/i, ""));
}
export async function runCli(args: readonly string[], runtime: CliRuntime, signal?: AbortSignal): Promise<CliResult> {
  if (signal?.aborted) return fail("Aborted");
  const sink: ParseSink = { out: "", err: "" };
  const program = buildProgram(runtime, sink, signal);
  try {
    await program.parseAsync([...args], { from: "user" });
    return sink.result ?? textOk(sink.out.trimEnd());
  } catch (error) {
    if (error instanceof CommanderError) return mapCommanderError(error, sink);
    const message = safeError(error);
    logEvent(runtime.observability, "cli.error", { command: safeCommand(args[0]), error: message });
    return fail(message);
  }
}
export function createCli(options: CliOptions): Plugin {
  return {
    manifest: { id: "cli", requires: [operations.name], provides: [cli.name] },
    setup(ctx) {
      const ops = ctx.get(operations);
      if (!ops) throw new Error("Missing operations");
      let stopped = false;
      ctx.effect(() => () => {
        stopped = true;
      });
      const run = (args: readonly string[], signal?: AbortSignal) =>
        stopped
          ? Promise.resolve(fail("CLI plugin stopped"))
          : runCli(args, { health: options.health, observability: options.observability, operations: ops }, signal);
      ctx.provide(cli, Object.freeze({ run }));
    },
  };
}
