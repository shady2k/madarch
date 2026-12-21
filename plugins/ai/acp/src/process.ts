import { spawn, type ChildProcess } from "node:child_process";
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
  readonly stdin: NodeJS.WritableStream;
  readonly stdout: NodeJS.ReadableStream;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals): boolean;
  once(ev: "exit" | "error", fn: (...a: unknown[]) => void): this;
  off(ev: "exit" | "error", fn: (...a: unknown[]) => void): this;
}
type Opts = { cwd: string; env: NodeJS.ProcessEnv; stdio: ["pipe", "pipe", "pipe"] };
export type AcpProcessSpawner = (cmd: string, args: readonly string[], opts: Opts) => AcpChildProcess;
const SAFE = ["PATH", "HOME", "TMPDIR", "TEMP", "LANG", "LC_ALL"];
const pickEnv = (extra: readonly string[] = []) =>
  Object.fromEntries(
    [...new Set([...SAFE, ...extra])].flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]]])),
  );
export function spawnAcpChild(p: AcpProfile, custom?: AcpProcessSpawner): AcpChildProcess {
  const opts: Opts = { cwd: p.cwd ?? process.cwd(), env: pickEnv(p.envAllowlist), stdio: ["pipe", "pipe", "pipe"] };
  if (custom) return custom(p.command, p.args ?? [], opts);
  const c: ChildProcess = spawn(p.command, [...(p.args ?? [])], opts);
  if (!c.stdin || !c.stdout) throw new Error("ACP child stdio unavailable");
  c.stderr?.resume();
  return c as unknown as AcpChildProcess;
}
export function toWebStreams(child: AcpChildProcess) {
  const [stdin, stdout] = [child.stdin as Writable, child.stdout as Readable];
  stdin.on("error", () => undefined);
  stdout.on("error", () => undefined);
  return {
    writable: Writable.toWeb(stdin) as WritableStream<Uint8Array>,
    readable: Readable.toWeb(stdout) as unknown as ReadableStream<Uint8Array>,
  };
}
const done = (c: AcpChildProcess) => c.exitCode !== null || c.signalCode !== null;
const wait = (c: AcpChildProcess, ms: number): Promise<boolean> =>
  done(c)
    ? Promise.resolve(true)
    : new Promise((r) => {
        const on = () => {
          clearTimeout(t);
          r(true);
        };
        const t = setTimeout(() => {
          c.off("exit", on);
          r(done(c));
        }, ms).unref();
        c.once("exit", on);
      });
export async function reapChild(c: AcpChildProcess, g = 400, tm = 400, k = 400): Promise<boolean> {
  const steps = [
    [() => (c.stdin as Writable).end(), g],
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
