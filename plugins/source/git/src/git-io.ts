import { execFile } from "node:child_process";

export function git(
  root: string,
  args: readonly string[],
  signal: AbortSignal,
  input?: string,
  maxBuffer = 16 * 1024 * 1024,
): Promise<Buffer> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      ["--no-replace-objects", "-c", "safe.directory=" + root, "-C", root, ...args],
      {
        env: {
          PATH: "/usr/bin:/bin:/run/current-system/sw/bin",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_NO_LAZY_FETCH: "1",
        },
        signal,
        maxBuffer,
        timeout: 15_000,
        encoding: "buffer",
      },
      (error, stdout) => {
        if (error) reject(new Error("Git source command failed", { cause: error }));
        else resolve(stdout);
      },
    );
    child.stdin?.on("error", reject);
    child.stdin?.end(input);
  });
}
