import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";

export interface FillSandbox {
  readonly executable: string;
  readonly guard: string;
}

const launchArgs = (sandbox: FillSandbox): string[] => [
  "--unshare-all",
  "--unshare-user",
  "--disable-userns",
  "--die-with-parent",
  "--new-session",
  "--clearenv",
  "--proc",
  "/proc",
  "--cap-drop",
  "ALL",
  "--ro-bind-try",
  "/lib",
  "/lib",
  "--ro-bind-try",
  "/lib64",
  "/lib64",
  "--ro-bind-try",
  "/usr/lib",
  "/usr/lib",
  "--ro-bind",
  sandbox.executable,
  "/worker",
  "--ro-bind",
  sandbox.guard,
  "/guard.so",
  "--setenv",
  "LD_PRELOAD",
  "/guard.so",
  "--chdir",
  "/",
  "--",
  "/worker",
];
export function runSandbox(sandbox: FillSandbox | undefined, input: unknown, signal: AbortSignal): Promise<unknown> {
  if (!sandbox || process.platform !== "linux" || !isAbsolute(sandbox.executable) || !isAbsolute(sandbox.guard))
    return Promise.reject(new Error("Fill sandbox requires a Linux worker and seccomp guard with absolute paths"));
  return new Promise((resolve, reject) => {
    const worker = execFile(
      "/usr/bin/bwrap",
      launchArgs(sandbox),
      {
        env: {},
        signal,
        encoding: "utf8",
        timeout: 60_000,
        maxBuffer: 64 * 1024 * 1024,
        killSignal: "SIGKILL",
      },
      (error, stdout) => {
        if (error) {
          reject(new Error("Isolated fill worker failed", { cause: error }));
          return;
        }
        try {
          resolve(JSON.parse(stdout) as unknown);
        } catch {
          reject(new Error("Invalid isolated fill worker response"));
        }
      },
    );
    worker.stdin?.on("error", reject);
    worker.stdin?.end(JSON.stringify(input));
  });
}
