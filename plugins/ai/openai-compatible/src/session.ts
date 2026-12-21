import {
  AiError,
  type AiProviderSession,
  type AiTool,
  type AiTurnInput,
  type AiTurnOutput,
  type AiTurnResult,
  type AiUsage,
} from "@madarch/contract-ai";
import OpenAI from "openai";
import type { ChatCompletion, ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources/chat/completions";
import { compileTools, upperBoundInputTokens, type OpenAiTokenBound } from "./codec.ts";

interface SessionConfig {
  readonly baseURL: string;
  readonly model: string;
  readonly apiKey: string;
  readonly tokenBound: OpenAiTokenBound | undefined;
  readonly fetch?: typeof fetch;
  readonly instructions: string;
  readonly tools: readonly AiTool[];
}
function toMessage(input: AiTurnInput): ChatCompletionMessageParam {
  if (input.kind === "text") return { role: "user", content: input.text };
  return { role: "tool", tool_call_id: input.callId, content: JSON.stringify(input.value ?? null) };
}
const safeInt = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
function parseUsage(raw: ChatCompletion["usage"] | undefined): AiUsage {
  const totalTokens = safeInt(raw?.total_tokens);
  if (totalTokens === undefined) return { kind: "unknown" };
  const [inputTokens, outputTokens] = [safeInt(raw?.prompt_tokens), safeInt(raw?.completion_tokens)];
  return {
    kind: "reported",
    totalTokens,
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
  };
}
function parseToolArgs(raw: unknown): unknown {
  if (typeof raw !== "string" || !raw.trim()) throw new Error("Invalid tool arguments");
  const args: unknown = JSON.parse(raw);
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Expected tool argument object");
  return args;
}
function parseCall(call: ChatCompletionToolCall, names: ReadonlyMap<string, string>) {
  if (call.type !== "function" || typeof call.id !== "string" || !call.id.trim()) throw new Error("Invalid tool call");
  const name = names.get(call.function.name);
  if (!name) throw new Error("Undeclared tool call");
  return {
    kind: "toolCall",
    callId: call.id,
    name,
    input: parseToolArgs(call.function.arguments),
  } satisfies AiTurnOutput;
}
type ChatCompletionToolCall = NonNullable<ChatCompletion["choices"][number]["message"]["tool_calls"]>[number];
function onlyCall(raw: unknown): ChatCompletionToolCall | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > 1) throw new Error("Invalid provider tool calls");
  if (raw.length === 0) return undefined;
  const call: unknown = raw[0];
  if (!call || typeof call !== "object") throw new Error("Invalid provider tool call");
  return call as ChatCompletionToolCall;
}
function parseOutput(completion: ChatCompletion, names: ReadonlyMap<string, string>) {
  const msg =
    Array.isArray(completion.choices) && completion.choices.length === 1 ? completion.choices[0]?.message : undefined;
  if (!msg) throw new Error("Invalid provider response");
  const call = onlyCall(msg.tool_calls);
  if (call)
    return {
      output: parseCall(call, names),
      assistant: { role: "assistant" as const, content: null, tool_calls: [call] },
    };
  if (typeof msg.content !== "string") throw new Error("Invalid provider text response");
  const text = msg.content;
  return { output: { kind: "text" as const, text }, assistant: { role: "assistant" as const, content: text } };
}
function toProviderError(err: unknown, signal: AbortSignal, usage: AiUsage): AiError {
  if (signal.aborted) return new AiError("cancelled", "OpenAI-compatible request cancelled", usage);
  const status: unknown = err instanceof OpenAI.APIError ? err.status : undefined;
  const http = safeInt(status);
  const suffix = http && http >= 100 && http <= 599 ? ` (HTTP ${String(http)})` : "";
  return new AiError("provider_error", `OpenAI-compatible request failed${suffix}`, usage);
}
type OpenAiState = {
  readonly client: OpenAI;
  readonly model: string;
  readonly tokenBound: OpenAiTokenBound | undefined;
  readonly toolDefs: readonly ChatCompletionTool[];
  readonly toInternal: ReadonlyMap<string, string>;
  readonly messages: ChatCompletionMessageParam[];
  closed: boolean;
};
const ZERO_USAGE: AiUsage = Object.freeze({ kind: "reported", totalTokens: 0 });
async function runOpenAiTurn(
  st: OpenAiState,
  input: AiTurnInput,
  maxTotalTokens: number,
  signal: AbortSignal,
): Promise<AiTurnResult> {
  if (st.closed || signal.aborted) throw new AiError("cancelled", "Provider turn cancelled", ZERO_USAGE);
  if (!st.tokenBound)
    throw new AiError("unsupported_budget", "Profile lacks verified hard total token ceiling", ZERO_USAGE);
  const nextMsg = toMessage(input);
  const maxCompletionTokens =
    maxTotalTokens - upperBoundInputTokens([...st.messages, nextMsg], st.toolDefs, st.tokenBound);
  if (!Number.isSafeInteger(maxTotalTokens) || maxCompletionTokens < 1)
    throw new AiError(
      "unsupported_budget",
      "Remaining token budget cannot guarantee prompt and completion",
      ZERO_USAGE,
    );
  st.messages.push(nextMsg);
  let usage: AiUsage = { kind: "unknown" };
  try {
    const res = await st.client.chat.completions.create(
      {
        model: st.model,
        messages: st.messages,
        max_completion_tokens: maxCompletionTokens,
        ...(st.toolDefs.length > 0 ? { tools: [...st.toolDefs], parallel_tool_calls: false } : {}),
      },
      { signal },
    );
    usage = parseUsage(res.usage);
    const { output, assistant } = parseOutput(res, st.toInternal);
    st.messages.push(assistant);
    return { output, usage };
  } catch (err) {
    throw toProviderError(err, signal, usage);
  }
}
export function createOpenAiSession(cfg: SessionConfig): AiProviderSession {
  const client = new OpenAI({
    apiKey: cfg.apiKey,
    baseURL: cfg.baseURL,
    maxRetries: 0,
    dangerouslyAllowBrowser: typeof process !== "undefined" && Boolean(process.versions.node),
    ...(cfg.fetch ? { fetch: cfg.fetch } : {}),
  });
  const { toolDefs, toInternal } = compileTools(cfg.tools);
  const st: OpenAiState = {
    client,
    model: cfg.model,
    tokenBound: cfg.tokenBound,
    toolDefs,
    toInternal,
    messages: [{ role: "system", content: cfg.instructions }],
    closed: false,
  };
  return {
    turn: (input, { maxTotalTokens }, signal) => runOpenAiTurn(st, input, maxTotalTokens, signal),
    close: () => (st.closed ? Promise.resolve() : (([st.closed, st.messages.length] = [true, 0]), Promise.resolve())),
  };
}
