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
import type {
  ChatCompletion,
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";

export interface SessionConfig {
  readonly baseURL: string;
  readonly model: string;
  readonly apiKey: string;
  readonly defaultHeaders?: Readonly<Record<string, string>>;
  readonly fetch?: typeof fetch;
  readonly instructions: string;
  readonly tools: readonly AiTool[];
}

const TOKEN_OVERHEAD = 32;

function estimateTokens(messages: readonly ChatCompletionMessageParam[], tools: readonly ChatCompletionTool[]): number {
  const chars = JSON.stringify(messages).length + (tools.length ? JSON.stringify(tools).length : 0);
  return Math.ceil(chars / 4) + TOKEN_OVERHEAD;
}

function toToolDefs(tools: readonly AiTool[]): ChatCompletionTool[] {
  return tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: { type: "object", additionalProperties: true },
    },
  }));
}

function toMessage(input: AiTurnInput): ChatCompletionMessageParam {
  if (input.kind === "text") return { role: "user", content: input.text };
  return { role: "tool", tool_call_id: input.callId, content: JSON.stringify(input.value ?? null) };
}

function parseUsage(raw: ChatCompletion["usage"]): AiUsage {
  if (!raw || typeof raw.total_tokens !== "number" || !Number.isSafeInteger(raw.total_tokens) || raw.total_tokens < 0) {
    return { kind: "unknown" };
  }
  const inputTokens =
    typeof raw.prompt_tokens === "number" && Number.isSafeInteger(raw.prompt_tokens) ? raw.prompt_tokens : undefined;
  const outputTokens =
    typeof raw.completion_tokens === "number" && Number.isSafeInteger(raw.completion_tokens)
      ? raw.completion_tokens
      : undefined;
  return {
    kind: "reported",
    totalTokens: raw.total_tokens,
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

function parseOutput(
  completion: ChatCompletion,
  allowedTools: ReadonlySet<string>,
  usage: AiUsage,
): { readonly output: AiTurnOutput; readonly assistant: ChatCompletionMessageParam } {
  const msg = completion.choices[0]?.message;
  if (!msg) throw new AiError("provider_error", "Empty provider response", usage);
  const call = msg.tool_calls?.find((tc) => tc.type === "function");
  if (call && call.type === "function") {
    if (!allowedTools.has(call.function.name)) {
      throw new AiError("provider_error", `Undeclared tool call: ${call.function.name}`, usage);
    }
    const input = parseToolArgs(call.function.arguments, usage);
    return {
      output: { kind: "toolCall", callId: call.id, name: call.function.name, input },
      assistant: { role: "assistant", content: msg.content, tool_calls: [call] },
    };
  }
  const text = typeof msg.content === "string" ? msg.content : "";
  return { output: { kind: "text", text }, assistant: { role: "assistant", content: text } };
}

function toProviderError(err: unknown, signal: AbortSignal): AiError {
  if (err instanceof AiError) return err;
  if (signal.aborted) return new AiError("cancelled", "OpenAI-compatible request cancelled", { kind: "unknown" });
  const msg = err instanceof Error ? err.message : "OpenAI-compatible request failed";
  return new AiError("provider_error", msg, { kind: "unknown" });
}

type OpenAiState = {
  readonly client: OpenAI;
  readonly model: string;
  readonly toolDefs: readonly ChatCompletionTool[];
  readonly allowedTools: ReadonlySet<string>;
  readonly messages: ChatCompletionMessageParam[];
  closed: boolean;
};

async function runOpenAiTurn(
  st: OpenAiState,
  input: AiTurnInput,
  maxTotalTokens: number,
  signal: AbortSignal,
): Promise<AiTurnResult> {
  if (st.closed || signal.aborted) throw new AiError("cancelled", "Provider turn cancelled");
  const nextMsg = toMessage(input);
  const maxCompletionTokens = maxTotalTokens - estimateTokens([...st.messages, nextMsg], st.toolDefs);
  if (!Number.isSafeInteger(maxTotalTokens) || maxCompletionTokens < 1) {
    throw new AiError("unsupported_budget", "Remaining token budget cannot fit prompt and completion");
  }
  st.messages.push(nextMsg);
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
    const usage = parseUsage(res.usage);
    const { output, assistant } = parseOutput(res, st.allowedTools, usage);
    st.messages.push(assistant);
    return { output, usage };
  } catch (err) {
    throw toProviderError(err, signal);
  }
}

export function createOpenAiSession(cfg: SessionConfig): AiProviderSession {
  const client = new OpenAI({
    apiKey: cfg.apiKey,
    baseURL: cfg.baseURL,
    maxRetries: 0,
    ...(cfg.defaultHeaders ? { defaultHeaders: { ...cfg.defaultHeaders } } : {}),
    ...(cfg.fetch ? { fetch: cfg.fetch } : {}),
  });
  const st: OpenAiState = {
    client,
    model: cfg.model,
    toolDefs: toToolDefs(cfg.tools),
    allowedTools: new Set(cfg.tools.map((t) => t.name)),
    messages: [{ role: "system", content: cfg.instructions }],
    closed: false,
  };
  return {
    turn: (input, { maxTotalTokens }, signal) => runOpenAiTurn(st, input, maxTotalTokens, signal),
    close() {
      if (!st.closed) {
        st.closed = true;
        st.messages.length = 0;
      }
      return Promise.resolve();
    },
  };
}
