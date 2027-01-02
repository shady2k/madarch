import { z } from "zod";
import { AiError } from "@madarch/contract-ai";
import type * as A from "@madarch/contract-ai";
export type EventDraft = Omit<A.AiRunEvent, "runId" | "sequence" | "timestamp">;
const count = z.number().int().nonnegative();
const sampleSchema = z.object({
  scope: z.literal("run"),
  sequence: count.min(1),
  source: z.string().refine((value) => value.trim().length > 0),
  mode: z.enum(["delta", "cumulative"]),
  totalTokens: count,
  inputTokens: count.optional(),
  outputTokens: count.optional(),
});
const metaSchema = z.object({ madarchUsage: sampleSchema });
const windowSchema = z.object({ used: count, size: count.min(1) });
const chunkSchema = z.object({ type: z.literal("text"), text: z.string() });
const updateSchema = z.object({
  sessionUpdate: z.string(),
  content: z.json().optional(),
  title: z.json().optional(),
  rawInput: z.json().optional(),
  rawOutput: z.json().optional(),
  toolCallId: z.json().optional(),
  status: z.json().optional(),
  _meta: z.json().optional(),
  used: z.json().optional(),
  size: z.json().optional(),
});
const notificationSchema = z.object({ update: updateSchema });
type Update = z.infer<typeof updateSchema>;
export function extractUsageSample(meta: object | null | undefined): A.AiUsageSample | undefined {
  const result = metaSchema.safeParse(meta);
  if (!result.success) return undefined;
  const { inputTokens, outputTokens, ...sample } = result.data.madarchUsage;
  return Object.freeze({
    ...sample,
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
  });
}
function extractContextWindow(update: Update): A.AiContextWindow | undefined {
  const result = windowSchema.safeParse(update);
  return result.success ? Object.freeze(result.data) : undefined;
}
const textOf = (u: Update) => {
  const parsed = chunkSchema.safeParse(u.content);
  if (!parsed.success) throw new AiError("protocol_error", "Malformed ACP content chunk");
  return parsed.data.text;
};
const callEx = (u: Update) => ({
  ...(typeof u.title === "string" ? { tool: u.title } : {}),
  ...(u.rawInput !== undefined ? { input: u.rawInput } : {}),
});
const toolEv = (kind: "tool-call" | "tool-update", u: Update): EventDraft => {
  if (typeof u.toolCallId !== "string" || !u.toolCallId) throw new AiError("protocol_error", `Malformed ${kind}`);
  const ex = kind === "tool-call" ? callEx(u) : u.rawOutput !== undefined ? { output: u.rawOutput } : {};
  return { kind, callId: u.toolCallId, ...(typeof u.status === "string" ? { status: u.status } : {}), ...ex };
};
function usageUpdate(
  draft: EventDraft | undefined,
  sample: A.AiUsageSample | undefined,
  contextWindow: A.AiContextWindow | undefined,
) {
  return { ...(draft ? { draft } : {}), ...(sample ? { sample } : {}), ...(contextWindow ? { contextWindow } : {}) };
}
const MAP: Record<
  string,
  (u: Update) => { draft?: EventDraft; sample?: A.AiUsageSample; contextWindow?: A.AiContextWindow }
> = {
  agent_message_chunk: (u) => ({ draft: { kind: "message", text: textOf(u) } }),
  agent_thought_chunk: (u) => ({ draft: { kind: "thought", text: textOf(u) } }),
  tool_call: (u) => ({ draft: toolEv("tool-call", u) }),
  tool_call_update: (u) => ({ draft: toolEv("tool-update", u) }),
  usage_update: (u) => {
    const sample = extractUsageSample(typeof u._meta === "object" ? u._meta : undefined);
    const contextWindow = extractContextWindow(u);
    const draft: EventDraft | undefined =
      sample || contextWindow
        ? {
            kind: "usage",
            ...(sample ? { usage: sample } : {}),
            ...(contextWindow ? { contextWindow } : {}),
          }
        : undefined;
    return usageUpdate(draft, sample, contextWindow);
  },
};
export const adaptSessionUpdate = (notification: object) => {
  const parsed = notificationSchema.safeParse(notification);
  if (!parsed.success) throw new AiError("protocol_error", "Malformed ACP session notification");
  const { update } = parsed.data;
  return Object.hasOwn(MAP, update.sessionUpdate) ? (MAP[update.sessionUpdate]?.(update) ?? {}) : {};
};
