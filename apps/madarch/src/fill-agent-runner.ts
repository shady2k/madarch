import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import type { AgentRunner } from "@madarch/plugin-fill-agent";

type Turn = Awaited<ReturnType<AgentRunner>>;

function parseTurn(stdout: string): Turn {
  const result: unknown = JSON.parse(stdout);
  if (!result || typeof result !== "object" || !("tokens" in result) || typeof result.tokens !== "number")
    throw new Error("Invalid fill agent runner result");
  return result as Turn;
}

export function executableAgentRunner(executable: string): AgentRunner {
  if (!isAbsolute(executable)) throw new Error("MADARCH_FILL_AGENT_RUNNER must be an absolute executable path");
  return ({ signal, ...request }) =>
    new Promise((resolve, reject) => {
      const child = execFile(
        executable,
        [],
        { signal, killSignal: "SIGKILL", maxBuffer: 512 * 1024 },
        (error, stdout) => {
          if (error) {
            reject(new Error("Fill agent runner process failed"));
            return;
          }
          try {
            resolve(parseTurn(stdout));
          } catch {
            reject(new Error("Fill agent runner returned invalid JSON"));
          }
        },
      );
      child.stdin?.on("error", () => {
        /* execFile reports process failures */
      });
      child.stdin?.end(JSON.stringify(request));
    });
}
