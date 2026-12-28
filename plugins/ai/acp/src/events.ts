import { AiError } from "@madarch/contract-ai";
import type * as A from "@madarch/contract-ai";
export type EventDraft = Omit<A.AiRunEvent, "runId" | "sequence" | "timestamp">;
type Obj = Record<string, unknown>;
const isRec = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isN = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const optN = (v: unknown) => v === undefined || isN(v);
const hasNums = (u: Obj) =>
  isN(u.sequence) && u.sequence >= 1 && isN(u.totalTokens) && optN(u.inputTokens) && optN(u.outputTokens);
const hasMeta = (u: unknown): u is Obj & { source: string; mode: A.AiUsageMode } =>
  isRec(u) &&
  u.scope === "run" &&
  (u.mode === "delta" || u.mode === "cumulative") &&
  typeof u.source === "string" &&
  u.source.trim().length > 0;
export function extractUsageSample(meta: unknown): A.AiUsageSample | undefined {
  const u = isRec(meta) ? meta.madarchUsage : undefined;
  if (!hasMeta(u) || !hasNums(u)) return undefined;
  return Object.freeze({
    scope: "run",
    sequence: u.sequence as number,
    source: u.source,
    mode: u.mode,
    totalTokens: u.totalTokens as number,
    ...(isN(u.inputTokens) ? { inputTokens: u.inputTokens } : {}),
    ...(isN(u.outputTokens) ? { outputTokens: u.outputTokens } : {}),
  });
}
export function extractContextWindow(u: Obj): A.AiContextWindow | undefined {
  return isN(u.used) && isN(u.size) && u.size > 0 ? Object.freeze({ used: u.used, size: u.size }) : undefined;
}
const textOf = (u: Obj) => {
  if (!isRec(u.content) || u.content.type !== "text" || typeof u.content.text !== "string")
    throw new AiError("protocol_error", "Malformed ACP content chunk");
  return u.content.text;
};
const callEx = (u: Obj) => ({
  ...(typeof u.title === "string" ? { tool: u.title } : {}),
  ...(u.rawInput !== undefined ? { input: u.rawInput } : {}),
});
const toolEv = (kind: "tool-call" | "tool-update", u: Obj): EventDraft => {
  if (typeof u.toolCallId !== "string" || !u.toolCallId) throw new AiError("protocol_error", `Malformed ${kind}`);
  const ex = kind === "tool-call" ? callEx(u) : u.rawOutput !== undefined ? { output: u.rawOutput } : {};
  return { kind, callId: u.toolCallId, ...(typeof u.status === "string" ? { status: u.status } : {}), ...ex };
};
const MAP: Record<
  string,
  (u: Obj) => { draft?: EventDraft; sample?: A.AiUsageSample; contextWindow?: A.AiContextWindow }
> = {
  agent_message_chunk: (u) => ({ draft: { kind: "message", text: textOf(u) } }),
  agent_thought_chunk: (u) => ({ draft: { kind: "thought", text: textOf(u) } }),
  tool_call: (u) => ({ draft: toolEv("tool-call", u) }),
  tool_call_update: (u) => ({ draft: toolEv("tool-update", u) }),
  usage_update: (u) => {
    const sample = extractUsageSample(u._meta);
    const contextWindow = extractContextWindow(u);
    const draft: EventDraft | undefined =
      sample || contextWindow
        ? {
            kind: "usage",
            ...(sample ? { usage: sample } : {}),
            ...(contextWindow ? { contextWindow } : {}),
          }
        : undefined;
    return {
      ...(draft ? { draft } : {}),
      ...(sample ? { sample } : {}),
      ...(contextWindow ? { contextWindow } : {}),
    };
  },
};
export const adaptSessionUpdate = (p: unknown) => {
  if (!isRec(p) || !isRec(p.update) || typeof p.update.sessionUpdate !== "string")
    throw new AiError("protocol_error", "Malformed ACP session notification");
  return MAP[p.update.sessionUpdate]?.(p.update) ?? {};
};
