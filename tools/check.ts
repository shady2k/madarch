import { availableParallelism } from "node:os";
import path from "node:path";

export interface CheckStep {
  readonly name: string;
  readonly cmd: readonly string[];
  readonly after?: readonly string[];
}

export interface CheckResult {
  readonly name: string;
  readonly exitCode: number;
  readonly signalCode: string | null;
  readonly durationMs: number;
  readonly output: string;
}

export interface RunOptions {
  readonly cwd?: string;
  readonly concurrency?: number | undefined;
  readonly env?: Record<string, string | undefined>;
  readonly failFast?: boolean;
}

interface RunningStep {
  readonly step: CheckStep;
  readonly proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
  readonly startedAt: number;
  readonly done: Promise<CheckResult>;
}

interface CliArgs {
  readonly concurrency: number | undefined;
  readonly failFast: boolean;
}

function formatDuration(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`;
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function resolveConcurrency(explicit?: number): number {
  const value = explicit ?? parsePositiveInt(process.env.MADARCH_CHECK_CONCURRENCY);
  if (value !== undefined) return value;
  return Math.max(2, Math.min(availableParallelism(), 4));
}

function parseArgs(argv: readonly string[]): CliArgs {
  let concurrency: number | undefined;
  let failFast = true;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--keep-going") failFast = false;
    if (arg === "--concurrency") concurrency = parsePositiveInt(argv[++i]);
    if (arg?.startsWith("--concurrency=")) concurrency = parsePositiveInt(arg.slice("--concurrency=".length));
  }
  return { concurrency, failFast };
}

export function defaultSteps(cwd: string, bunBin: string = process.execPath): CheckStep[] {
  const knipBin = path.join(cwd, "node_modules", ".bin", "knip");
  return [
    { name: "lint", cmd: [bunBin, "run", "lint"] },
    {
      name: "compile",
      cmd: [
        bunBin,
        "build",
        "--compile",
        "apps/madarch/src/main.ts",
        "plugins/renderer/mermaid/src/engine.ts",
        "--outfile",
        ".tmp/madarch",
      ],
    },
    { name: "gates", cmd: [bunBin, "run", "gates"] },
    { name: "types", cmd: [bunBin, "run", "types"] },
    { name: "format", cmd: [bunBin, "run", "format"] },
    { name: "unused-all", cmd: [knipBin, "--include-entry-exports"] },
    { name: "unused-prod", cmd: [knipBin, "--production", "--strict", "--include-entry-exports"] },
    { name: "fixtures", cmd: [bunBin, "run", "fixtures"] },
    { name: "dependencies", cmd: [bunBin, "run", "dependencies"] },
    { name: "test", cmd: [bunBin, "run", "test"], after: ["compile"] },
  ];
}

async function waitForStep(
  step: CheckStep,
  proc: Bun.Subprocess<"ignore", "pipe", "pipe">,
  startedAt: number,
): Promise<CheckResult> {
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const output = [stdout, stderr].filter((part) => part.length > 0).join(stdout && stderr ? "\n" : "");
  return {
    name: step.name,
    exitCode,
    signalCode: proc.signalCode,
    durationMs: performance.now() - startedAt,
    output,
  };
}

function spawnStep(step: CheckStep, cwd: string, env: Record<string, string | undefined>): RunningStep {
  const startedAt = performance.now();
  const proc = Bun.spawn([...step.cmd], {
    cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
    detached: process.platform !== "win32",
  });
  const done = waitForStep(step, proc, startedAt);
  return { step, proc, startedAt, done };
}

function killProcessGroup(proc: Bun.Subprocess<"ignore", "pipe", "pipe">, signal: NodeJS.Signals): void {
  const pid = proc.pid;
  if (process.platform !== "win32" && pid > 0) {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      // Fall through to direct child kill when the group is already gone.
    }
  }
  try {
    proc.kill(signal);
  } catch {
    return;
  }
}

function stopRunning(running: ReadonlyMap<string, RunningStep>, killTimers: ReturnType<typeof setTimeout>[]): void {
  for (const entry of running.values()) {
    killProcessGroup(entry.proc, "SIGTERM");
  }
  if (running.size === 0) return;
  const targets = [...running.values()].map((entry) => entry.proc);
  const timer = setTimeout(() => {
    for (const proc of targets) killProcessGroup(proc, "SIGKILL");
  }, 1500);
  timer.unref();
  killTimers.push(timer);
}

function clearTimers(killTimers: ReturnType<typeof setTimeout>[]): void {
  for (const timer of killTimers) clearTimeout(timer);
  killTimers.length = 0;
}

function depsReady(step: CheckStep, completed: ReadonlyMap<string, CheckResult>): boolean {
  if (!step.after) return true;
  return step.after.every((dep) => completed.get(dep)?.exitCode === 0);
}

function reportResult(result: CheckResult, aborted: boolean): void {
  if (aborted) return;
  const duration = formatDuration(result.durationMs);
  if (result.exitCode === 0) {
    console.log(`[check] PASS ${result.name} (${duration})`);
    return;
  }
  const detail = result.signalCode ? `signal ${result.signalCode}` : `exit ${String(result.exitCode)}`;
  console.error(`[check] FAIL ${result.name} (${duration}, ${detail})`);
  if (result.output.length > 0) console.error(result.output.trimEnd());
}

function launchReady(
  pending: CheckStep[],
  running: Map<string, RunningStep>,
  completed: ReadonlyMap<string, CheckResult>,
  limit: number,
  cwd: string,
  env: Record<string, string | undefined>,
): void {
  for (let i = 0; i < pending.length && running.size < limit; ) {
    const step = pending[i];
    if (!step || !depsReady(step, completed)) {
      i++;
      continue;
    }
    pending.splice(i, 1);
    running.set(step.name, spawnStep(step, cwd, env));
  }
}

function hasBlockedOnly(pending: readonly CheckStep[], running: ReadonlyMap<string, RunningStep>): boolean {
  return running.size === 0 && pending.length > 0;
}

interface RunnerState {
  readonly pending: CheckStep[];
  readonly running: Map<string, RunningStep>;
  readonly completed: Map<string, CheckResult>;
  readonly killTimers: ReturnType<typeof setTimeout>[];
  firstFailure: CheckResult | undefined;
  interruptedSignal: NodeJS.Signals | undefined;
}

function isAborted(state: RunnerState, failFast: boolean): boolean {
  return state.interruptedSignal !== undefined || (state.firstFailure !== undefined && failFast);
}

function handleCompleted(state: RunnerState, result: CheckResult, failFast: boolean): void {
  state.running.delete(result.name);
  state.completed.set(result.name, result);
  reportResult(result, isAborted(state, failFast));
  if (result.exitCode !== 0 && !state.firstFailure && !state.interruptedSignal) {
    state.firstFailure = result;
    if (failFast) {
      state.pending.length = 0;
      stopRunning(state.running, state.killTimers);
    }
  }
}

function createState(steps: readonly CheckStep[]): RunnerState {
  return {
    pending: [...steps],
    running: new Map<string, RunningStep>(),
    completed: new Map<string, CheckResult>(),
    killTimers: [],
    firstFailure: undefined,
    interruptedSignal: undefined,
  };
}

function signalExitCode(signal: NodeJS.Signals): number {
  if (signal === "SIGINT") return 130;
  if (signal === "SIGTERM") return 143;
  return 1;
}

function summarizeRun(
  state: RunnerState,
  totalSteps: number,
  concurrency: number,
  startedAt: number,
): { exitCode: number; results: CheckResult[] } {
  const results = [...state.completed.values()];
  const total = formatDuration(performance.now() - startedAt);
  const passed = results.filter((r) => r.exitCode === 0).length;
  if (state.interruptedSignal) {
    console.log(
      `[check] Interrupted by ${state.interruptedSignal} after ${total}: ${String(passed)}/${String(totalSteps)} passed`,
    );
    return { exitCode: signalExitCode(state.interruptedSignal), results };
  }
  console.log(
    `[check] Done in ${total}: ${String(passed)}/${String(totalSteps)} passed (concurrency=${String(concurrency)})`,
  );
  const exitCode = state.firstFailure ? state.firstFailure.exitCode || 1 : 0;
  return { exitCode, results };
}

async function drainChecks(
  state: RunnerState,
  concurrency: number,
  failFast: boolean,
  cwd: string,
  env: Record<string, string | undefined>,
): Promise<void> {
  while (state.running.size > 0 || state.pending.length > 0) {
    const canLaunch = !isAborted(state, failFast);
    if (canLaunch) launchReady(state.pending, state.running, state.completed, concurrency, cwd, env);
    if (hasBlockedOnly(state.pending, state.running)) break;
    handleCompleted(state, await Promise.race([...state.running.values()].map((entry) => entry.done)), failFast);
  }
}

export async function runChecks(
  steps: readonly CheckStep[],
  options: RunOptions = {},
): Promise<{ exitCode: number; results: CheckResult[] }> {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const concurrency = resolveConcurrency(options.concurrency);
  const failFast = options.failFast ?? true;
  const startedAt = performance.now();
  const state = createState(steps);
  const onSignal = (signal: NodeJS.Signals): void => {
    if (!state.interruptedSignal) state.interruptedSignal = signal;
    state.pending.length = 0;
    stopRunning(state.running, state.killTimers);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    await drainChecks(state, concurrency, failFast, cwd, env);
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    clearTimers(state.killTimers);
  }
  return summarizeRun(state, steps.length, concurrency, startedAt);
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  const cwd = process.cwd();
  const { exitCode } = await runChecks(defaultSteps(cwd), {
    cwd,
    concurrency: args.concurrency,
    failFast: args.failFast,
  });
  process.exit(exitCode);
}
