import { AiError, type AiTool } from "@madarch/contract-ai";
import type { ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources/chat/completions";

export interface OpenAiTokenBound {
  readonly kind: "verified-byte-bound";
  readonly enforcesMaxCompletionTokens: true;
  readonly maxServerPrefixTokens: number;
  readonly perMessageOverhead: number;
  readonly perToolOverhead: number;
  readonly requestOverhead: number;
}
const VALID_FN_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const isNonNegInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const utf8Bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v), "utf8");
export function validateTokenBound(b: OpenAiTokenBound | undefined, id: string): OpenAiTokenBound | undefined {
  if (!b) return undefined;
  const raw = b as unknown as Readonly<Record<string, unknown>>;
  const nums = [raw.maxServerPrefixTokens, raw.perMessageOverhead, raw.perToolOverhead, raw.requestOverhead];
  if (raw.kind !== "verified-byte-bound" || raw.enforcesMaxCompletionTokens !== true || !nums.every(isNonNegInt))
    throw new Error(`Invalid tokenBound for profile: ${id}`);
  return Object.freeze({ ...b });
}
type Messages = readonly ChatCompletionMessageParam[];
type Tools = readonly ChatCompletionTool[];
export function upperBoundInputTokens(messages: Messages, tools: Tools, b: OpenAiTokenBound): number {
  let total = b.requestOverhead + b.maxServerPrefixTokens;
  for (const m of messages) total += utf8Bytes(m) + b.perMessageOverhead;
  for (const t of tools) total += utf8Bytes(t) + b.perToolOverhead;
  return total;
}
function encodeToolName(name: string, used: ReadonlySet<string>): string {
  const base = name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "tool";
  if (VALID_FN_NAME.test(base) && !used.has(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const suffix = `_${String(i)}`;
    const candidate = `${base.slice(0, 64 - suffix.length)}${suffix}`;
    if (VALID_FN_NAME.test(candidate) && !used.has(candidate)) return candidate;
  }
  throw new AiError("provider_error", `Cannot encode tool name: ${name}`);
}
export function compileTools(tools: readonly AiTool[]) {
  const [used, toInternal, toolDefs] = [new Set<string>(), new Map<string, string>(), [] as ChatCompletionTool[]];
  for (const t of tools) {
    const name = encodeToolName(t.name, used);
    used.add(name);
    toInternal.set(name, t.name);
    const parameters = t.parameters ? { ...t.parameters } : { type: "object", additionalProperties: true };
    toolDefs.push({ type: "function", function: { name, description: t.description, parameters } });
  }
  return { toolDefs, toInternal };
}
