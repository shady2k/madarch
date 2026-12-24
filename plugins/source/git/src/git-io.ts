import { execFile } from "node:child_process";

function gitArgs(root: string, args: readonly string[], network: boolean): string[] {
  return [
    "--no-replace-objects",
    "-c",
    "safe.directory=" + root,
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "protocol.allow=never",
    ...(network ? ["-c", "protocol.https.allow=always", "-c", "protocol.ssh.allow=always"] : []),
    "-c",
    "http.followRedirects=false",
    "-c",
    "credential.helper=",
    "-C",
    root,
    ...args,
  ];
}
export function git(
  root: string,
  args: readonly string[],
  signal: AbortSignal,
  input?: string,
  maxBuffer = 16 * 1024 * 1024,
  transport?: Readonly<Record<string, string>>,
  network = false,
): Promise<Buffer> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      gitArgs(root, args, network),
      {
        env: {
          PATH: "/usr/bin:/bin:/run/current-system/sw/bin",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_NO_LAZY_FETCH: "1",
          GIT_TERMINAL_PROMPT: "0",
          GIT_SSH_COMMAND: "ssh -F /dev/null -o BatchMode=yes -o StrictHostKeyChecking=yes",
          GIT_CEILING_DIRECTORIES: root,
          ...transport,
        },
        signal,
        maxBuffer,
        timeout: 15_000,
        encoding: "buffer",
      },
      (error, stdout) => {
        if (error) reject(new Error("Git source command failed"));
        else resolve(stdout);
      },
    );
    child.stdin?.on("error", reject);
    child.stdin?.end(input);
  });
}
