import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
export type AcpProfile = Readonly<{
  id: string;
  command: string;
  args?: readonly string[];
  cwd?: string;
  envAllowlist?: readonly string[];
  graceMs?: number;
  termMs?: number;
  killMs?: number;
}>;
export interface AcpChildProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals): boolean;
  once(ev: "exit" | "error", fn: (...a: unknown[]) => void): this;
  off(ev: "exit" | "error", fn: (...a: unknown[]) => void): this;
}
type Opts = { cwd: string; env: NodeJS.ProcessEnv; stdio: ["pipe", "pipe", "pipe"] };
export type AcpProcessSpawner = (cmd: string, args: readonly string[], opts: Opts) => AcpChildProcess;
const SAFE = ["PATH", "HOME", "TMPDIR", "TEMP", "LANG", "LC_ALL"];
const failed = new WeakSet<AcpChildProcess>();
const pickEnv = (extra: readonly string[] = []) =>
  Object.fromEntries(
    [...new Set([...SAFE, ...extra])].flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]]])),
  );
const realSpawn = (p: AcpProfile, opts: Opts) => {
  const raw = spawn(p.command, [...(p.args ?? [])], opts);
  raw.stderr.resume();
  return raw;
};
export function spawnAcpChild(
  p: AcpProfile,
  custom?: AcpProcessSpawner,
  onError?: (err: unknown) => void,
): AcpChildProcess {
  const opts: Opts = { cwd: p.cwd ?? process.cwd(), env: pickEnv(p.envAllowlist), stdio: ["pipe", "pipe", "pipe"] };
  const child: AcpChildProcess = custom ? custom(p.command, p.args ?? [], opts) : realSpawn(p, opts);
  child.once("error", (err) => {
    failed.add(child);
    onError?.(err);
  });
  return child;
}
export function toWebStreams(child: AcpChildProcess) {
  const [stdin, stdout] = [child.stdin, child.stdout];
  stdin.on("error", () => undefined);
  stdout.on("error", () => undefined);
  const reader = Readable.toWeb(stdout).getReader();
  const readable = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const result = await reader.read();
      const value: unknown = result.value;
      if (result.done) {
        reader.releaseLock();
        controller.close();
      } else if (value instanceof Uint8Array) {
        controller.enqueue(value);
      } else {
        await reader.cancel();
        throw new TypeError("ACP stdout must contain bytes");
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return { writable: Writable.toWeb(stdin) as WritableStream<Uint8Array>, readable };
}
const done = (c: AcpChildProcess) => c.exitCode !== null || c.signalCode !== null || failed.has(c);
const wait = (c: AcpChildProcess, ms: number): Promise<boolean> =>
  done(c)
    ? Promise.resolve(true)
    : new Promise((r) => {
        const clean = () => {
          clearTimeout(t);
          c.off("exit", on);
          c.off("error", on);
        };
        const on = () => {
          clean();
          r(true);
        };
        const t = setTimeout(() => {
          clean();
          r(done(c));
        }, ms).unref();
        c.once("exit", on);
        c.once("error", on);
      });
export async function reapChild(c: AcpChildProcess, g = 400, tm = 400, k = 400): Promise<boolean> {
  const steps = [
    [() => c.stdin.end(), g],
    [() => c.kill("SIGTERM"), tm],
    [() => c.kill("SIGKILL"), k],
  ] as const;
  for (const [act, ms] of steps) {
    if (done(c)) return true;
    try {
      act();
    } catch {
      /* exited */
    }
    if (await wait(c, ms)) return true;
  }
  return done(c);
}
