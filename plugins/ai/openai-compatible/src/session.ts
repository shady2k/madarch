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
  readonly tokenBound?: OpenAiTokenBound;
  readonly defaultHeaders?: Readonly<Record<string, string>>;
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

function parseToolArgs(raw: string, usage: AiUsage): unknown {
  try {
    return JSON.parse(raw || "{}") as unknown;
  } catch {
    throw new AiError("provider_error", "Invalid tool call arguments JSON", usage);
  }
}

const firstMessage = (completion: ChatCompletion) =>
  Array.isArray(completion.choices) ? completion.choices[0]?.message : undefined;
function parseOutput(completion: ChatCompletion, toInternal: ReadonlyMap<string, string>, usage: AiUsage) {
  const msg = firstMessage(completion);
  if (!msg) throw new AiError("provider_error", "Empty provider response", usage);
  const call = msg.tool_calls?.find((tc) => tc.type === "function");
  if (call) {
    const name = toInternal.get(call.function.name);
    if (!name) throw new AiError("provider_error", `Undeclared tool call: ${call.function.name}`, usage);
    const output: AiTurnOutput = {
      kind: "toolCall",
      callId: call.id,
      name,
      input: parseToolArgs(call.function.arguments, usage),
    };
    return { output, assistant: { role: "assistant" as const, content: msg.content, tool_calls: [call] } };
  }
  const text = typeof msg.content === "string" ? msg.content : "";
  return { output: { kind: "text" as const, text }, assistant: { role: "assistant" as const, content: text } };
}
function toProviderError(err: unknown, signal: AbortSignal, usage: AiUsage = { kind: "unknown" }): AiError {
  if (err instanceof AiError) return err;
  if (signal.aborted) return new AiError("cancelled", "OpenAI-compatible request cancelled", usage);
  const msg = err instanceof Error ? err.message : "OpenAI-compatible request failed";
  return new AiError("provider_error", msg, usage);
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
    const { output, assistant } = parseOutput(res, st.toInternal, usage);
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
    ...(cfg.defaultHeaders ? { defaultHeaders: { ...cfg.defaultHeaders } } : {}),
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
