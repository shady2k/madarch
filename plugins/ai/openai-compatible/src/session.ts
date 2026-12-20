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

interface SessionConfig {
  readonly baseURL: string;
  readonly model: string;
  readonly apiKey: string;
  readonly tokenBudgetMode?: "byte-bound" | "unsupported";
  readonly defaultHeaders?: Readonly<Record<string, string>>;
  readonly fetch?: typeof fetch;
  readonly instructions: string;
  readonly tools: readonly AiTool[];
}

const [MSG_OVERHEAD, TOOL_OVERHEAD, REQ_OVERHEAD] = [16, 32, 64];
const utf8Bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v), "utf8");

function upperBoundInputTokens(
  messages: readonly ChatCompletionMessageParam[],
  tools: readonly ChatCompletionTool[],
): number {
  let total = REQ_OVERHEAD;
  for (const m of messages) total += utf8Bytes(m) + MSG_OVERHEAD;
  for (const t of tools) total += utf8Bytes(t) + TOOL_OVERHEAD;
  return total;
}

function toToolDefs(tools: readonly AiTool[]): ChatCompletionTool[] {
  return tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters ? { ...t.parameters } : { type: "object", additionalProperties: true },
    },
  }));
}

function toMessage(input: AiTurnInput): ChatCompletionMessageParam {
  if (input.kind === "text") return { role: "user", content: input.text };
  return { role: "tool", tool_call_id: input.callId, content: JSON.stringify(input.value ?? null) };
}

const safeInt = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;

function parseUsage(raw: ChatCompletion["usage"]): AiUsage {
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

function parseOutput(
  completion: ChatCompletion,
  allowedTools: ReadonlySet<string>,
  usage: AiUsage,
): { readonly output: AiTurnOutput; readonly assistant: ChatCompletionMessageParam } {
  const msg = completion.choices[0]?.message;
  if (!msg) throw new AiError("provider_error", "Empty provider response", usage);
  const call = msg.tool_calls?.find((tc) => tc.type === "function");
  if (call) {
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
  readonly tokenBudgetMode: "byte-bound" | "unsupported";
  readonly toolDefs: readonly ChatCompletionTool[];
  readonly allowedTools: ReadonlySet<string>;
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
  if (st.tokenBudgetMode === "unsupported") {
    throw new AiError("unsupported_budget", "Profile does not support hard total token ceiling", ZERO_USAGE);
  }
  const nextMsg = toMessage(input);
  const maxCompletionTokens = maxTotalTokens - upperBoundInputTokens([...st.messages, nextMsg], st.toolDefs);
  if (!Number.isSafeInteger(maxTotalTokens) || maxCompletionTokens < 1) {
    throw new AiError("unsupported_budget", "Remaining token budget cannot guarantee prompt and completion", ZERO_USAGE);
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
  const isServerRuntime = typeof process !== "undefined" && Boolean(process.versions.node);
  const client = new OpenAI({
    apiKey: cfg.apiKey,
    baseURL: cfg.baseURL,
    maxRetries: 0,
    dangerouslyAllowBrowser: isServerRuntime,
    ...(cfg.defaultHeaders ? { defaultHeaders: { ...cfg.defaultHeaders } } : {}),
    ...(cfg.fetch ? { fetch: cfg.fetch } : {}),
  });
  const st: OpenAiState = {
    client,
    model: cfg.model,
    tokenBudgetMode: cfg.tokenBudgetMode ?? "byte-bound",
    toolDefs: toToolDefs(cfg.tools),
    allowedTools: new Set(cfg.tools.map((t) => t.name)),
    messages: [{ role: "system", content: cfg.instructions }],
    closed: false,
  };
  return {
    turn: (input, { maxTotalTokens }, signal) => runOpenAiTurn(st, input, maxTotalTokens, signal),
    close() {
      if (!st.closed) [st.closed, st.messages.length] = [true, 0];
      return Promise.resolve();
    },
  };
}
