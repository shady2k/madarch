import { AiError, type AiTool } from "@madarch/contract-ai";
import type { ChatCompletionTool } from "openai/resources/chat/completions";

const VALID_FN_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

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
