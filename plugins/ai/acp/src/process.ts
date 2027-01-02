import { spawn } from "node:child_process";
import { type Readable, Writable } from "node:stream";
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
  once(ev: "exit", fn: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  once(ev: "error", fn: (error: NodeJS.ErrnoException) => void): this;
  off(ev: "exit", fn: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  off(ev: "error", fn: (error: NodeJS.ErrnoException) => void): this;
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
  onError?: (err: NodeJS.ErrnoException) => void,
): AcpChildProcess {
  const opts: Opts = { cwd: p.cwd ?? process.cwd(), env: pickEnv(p.envAllowlist), stdio: ["pipe", "pipe", "pipe"] };
  const child: AcpChildProcess = custom ? custom(p.command, p.args ?? [], opts) : realSpawn(p, opts);
  child.once("error", (err) => {
    failed.add(child);
    onError?.(err);
  });
  return child;
}
type FromBytes = { from(source: AsyncIterable<Uint8Array>): ReadableStream<Uint8Array> };
export function toWebStreams(child: AcpChildProcess) {
  const [stdin, stdout] = [child.stdin, child.stdout];
  stdin.on("error", () => undefined);
  stdout.on("error", () => undefined);
  const readable = (ReadableStream as typeof ReadableStream & FromBytes).from(bytes(stdout));
  return { writable: Writable.toWeb(stdin) as WritableStream<Uint8Array>, readable };
}
async function* bytes(source: Readable): AsyncGenerator<Uint8Array> {
  for await (const chunk of source as AsyncIterable<Uint8Array | string>) {
    if (!(chunk instanceof Uint8Array)) throw new TypeError("ACP stdout must contain bytes");
    yield chunk;
  }
}
const done = (c: AcpChildProcess) => c.exitCode !== null || c.signalCode !== null || failed.has(c);
const wait = (c: AcpChildProcess, ms: number): Promise<boolean> =>
  done(c)
    ? Promise.resolve(true)
    : new Promise((r) => {
        const finish = (exited: boolean) => {
          clearTimeout(t);
          c.off("exit", on);
          c.off("error", on);
          r(exited);
        };
        const on = finish.bind(undefined, true);
        const t = setTimeout(() => {
          finish(done(c));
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
