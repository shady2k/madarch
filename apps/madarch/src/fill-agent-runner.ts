import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import type { AgentRunner } from "@madarch/plugin-fill-agent";

type Turn = Awaited<ReturnType<AgentRunner>>;
type Row = Readonly<Record<string, unknown>>;

const READ_NAMES = new Set(["graph.schema", "graph.search", "graph.show", "graph.text"]);
const STATUSES = new Set(["continue", "complete", "partial"]);
const isRecord = (value: unknown): value is Row => value !== null && typeof value === "object" && !Array.isArray(value);
function bad(reason: string): never {
  throw new Error(`Invalid fill agent runner result: ${reason}`);
}

function parseRead(raw: Row): Turn {
  if (Object.hasOwn(raw, "proposals") || Object.hasOwn(raw, "status")) bad("read turn includes proposals or status");
  if (!isRecord(raw.read) || typeof raw.read.name !== "string" || !READ_NAMES.has(raw.read.name))
    bad("invalid read operation");
  if (!Object.hasOwn(raw.read, "input")) bad("read turn missing input");
  return raw as Turn;
}

function parseSubmit(raw: Row): Turn {
  if (!Array.isArray(raw.proposals)) bad("proposals must be an array");
  if (typeof raw.status !== "string" || !STATUSES.has(raw.status)) bad("invalid status");
  return raw as Turn;
}

function parseTurn(result: unknown): Turn {
  if (!isRecord(result)) bad("turn must be a JSON object");
  if (typeof result.tokens !== "number" || !Number.isSafeInteger(result.tokens) || result.tokens < 1)
    bad("tokens must be a positive safe integer");
  if (Object.hasOwn(result, "read")) return parseRead(result);
  if (Object.hasOwn(result, "proposals") || Object.hasOwn(result, "status")) return parseSubmit(result);
  return bad("turn must include read or proposals with status");
}

function parseStdout(stdout: string): Turn {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error("Fill agent runner returned invalid JSON");
  }
  return parseTurn(parsed);
}

export function executableAgentRunner(executable: string): AgentRunner {
  if (!isAbsolute(executable)) throw new Error("MADARCH_FILL_AGENT_RUNNER must be an absolute executable path");
  return ({ signal, ...request }) =>
    new Promise((resolve, reject) => {
      const child = execFile(executable, [], { signal, killSignal: "SIGKILL", maxBuffer: 512 * 1024 }, (err, out) => {
        if (err) {
          reject(new Error("Fill agent runner process failed"));
          return;
        }
        try {
          resolve(parseStdout(out));
        } catch (cause) {
          reject(cause instanceof Error ? cause : new Error("Invalid fill agent runner result"));
        }
      });
      child.stdin?.on("error", () => {
        /* execFile reports process failures */
      });
      child.stdin?.end(JSON.stringify(request));
    });
}
