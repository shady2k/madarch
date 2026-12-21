import type { Readable } from "node:stream";
import { test } from "node:test";

export const CLI_PROCESS_TIMEOUT_MS = 15_000;
export const CLI_TEST_TIMEOUT_MS = 45_000;
export const SERVE_READY_TIMEOUT_MS = 20_000;
export const SERVE_TEST_TIMEOUT_MS = 60_000;

export function cliTest(name: string, fn: () => void | Promise<void>): void {
  void test(name, { timeout: CLI_TEST_TIMEOUT_MS }, fn);
}

export function serveTest(name: string, fn: () => void | Promise<void>): void {
  void test(name, { timeout: SERVE_TEST_TIMEOUT_MS }, fn);
}

type TimerScheduler = (fn: () => void, ms: number) => () => void;

const realTimer: TimerScheduler = (fn, ms) => {
  const id = setTimeout(fn, ms);
  return () => {
    clearTimeout(id);
  };
};

interface ServerProcessLike {
  readonly stdout: Readable | null;
  readonly exitCode?: number | null;
  once(event: "exit" | "error", listener: () => void): unknown;
  off?(event: "exit" | "error", listener: () => void): unknown;
}

export function waitForServerUrl(
  proc: ServerProcessLike,
  url: string,
  timeoutMs: number = SERVE_READY_TIMEOUT_MS,
  schedule: TimerScheduler = realTimer,
): Promise<string> {
  let out = "";
  const stdout = proc.stdout;
  if (!stdout || (proc.exitCode !== undefined && proc.exitCode !== null)) return Promise.resolve(out);
  return new Promise((resolve) => {
    const state = { settled: false };
    let cancelTimer: () => void = () => undefined;
    const finish = (): void => {
      if (state.settled) return;
      state.settled = true;
      cancelTimer();
      stdout.off("data", onData);
      proc.off?.("exit", finish);
      proc.off?.("error", finish);
      resolve(out);
    };
    const onData = (chunk: string | Buffer): void => {
      out += String(chunk);
      if (out.includes(url)) finish();
    };
    stdout.setEncoding("utf8");
    stdout.on("data", onData);
    proc.once("exit", finish);
    proc.once("error", finish);
    cancelTimer = schedule(finish, timeoutMs);
    if (state.settled) cancelTimer();
  });
}
