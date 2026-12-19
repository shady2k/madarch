import type { ExtensionPoint, Logger, Plugin, ServiceToken } from "@madarch/plugin-api";
import { operations } from "@madarch/contract-operations";
import type { Operations } from "@madarch/contract-operations";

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

export const cli: ServiceToken<Cli> = { name: "cli.v1" };

const CLEANUP_FAILURE_METRIC = "activation.cleanup_failure";

const ok = (output: unknown): CliResult => ({ exitCode: 0, output });
const fail = (error: string): CliResult => ({ exitCode: 1, output: { error } });

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "Operation failed";
}

function logEvent(obs: CliObservability, message: string, fields: Readonly<Record<string, unknown>>): void {
  obs.logger(crypto.randomUUID(), crypto.randomUUID()).log(message, fields);
}

function parseJsonInput(raw: string | undefined): { ok: true; value: unknown } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false, error: "Invalid JSON input" };
  }
}

function handleStatus(args: readonly string[], runtime: CliRuntime): CliResult {
  if (args.length > 1) return fail("Usage: status");
  const state = runtime.health();
  const cleanupFailures = runtime.observability.metric(CLEANUP_FAILURE_METRIC);
  logEvent(runtime.observability, "cli.status", { live: state.live, ready: state.ready, cleanupFailures });
  return ok({ live: state.live, ready: state.ready, metrics: { [CLEANUP_FAILURE_METRIC]: cleanupFailures } });
}

function handleDescribe(args: readonly string[], ops: Operations): CliResult {
  const name = args[1];
  if (args.length !== 2 || !name) return fail("Usage: describe <operation>");
  const info = ops.describe(name);
  return info ? ok(info) : fail("Operation not found");
}

async function handleInvoke(args: readonly string[], ops: Operations, signal?: AbortSignal): Promise<CliResult> {
  const name = args[1];
  if ((args.length !== 2 && args.length !== 3) || !name) return fail("Usage: invoke <operation> [json]");
  const parsed = parseJsonInput(args[2]);
  if (!parsed.ok) return fail(parsed.error);
  return ok(await ops.invoke(name, parsed.value, signal));
}

function runOperationCommand(
  command: string,
  args: readonly string[],
  ops: Operations,
  signal?: AbortSignal,
): Promise<CliResult> {
  if (command === "list") return Promise.resolve(args.length === 1 ? ok(ops.list()) : fail("Usage: list"));
  if (command === "describe") return Promise.resolve(handleDescribe(args, ops));
  if (command === "invoke") return handleInvoke(args, ops, signal);
  return Promise.resolve(fail(`Unknown command: ${command}`));
}

export async function runCli(args: readonly string[], runtime: CliRuntime, signal?: AbortSignal): Promise<CliResult> {
  if (signal?.aborted) return fail("Aborted");
  const command = args[0] ?? "status";
  try {
    if (command === "status") return handleStatus(args, runtime);
    if (!runtime.operations) return fail("Operations service unavailable");
    return await runOperationCommand(command, args, runtime.operations, signal);
  } catch (error) {
    const message = errorMessage(error);
    logEvent(runtime.observability, "cli.error", { command, error: message });
    return fail(message);
  }
}

export function createCli(options: CliOptions): Plugin {
  return {
    manifest: { id: "cli", requires: [operations.name], provides: [cli.name] },
    setup(ctx) {
      const ops = ctx.get(operations);
      if (!ops) throw new Error("Missing operations.v1");
      let stopped = false;
      ctx.effect(() => () => {
        stopped = true;
      });
      const service: Cli = Object.freeze({
        run: (args: readonly string[], signal?: AbortSignal) => {
          if (stopped) return Promise.resolve(fail("CLI plugin stopped"));
          return runCli(
            args,
            { health: options.health, observability: options.observability, operations: ops },
            signal,
          );
        },
      });
      ctx.provide(cli, service);
    },
  };
}
