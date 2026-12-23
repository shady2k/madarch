import { AiError, type Ai, type AiRunEvent, type RunPrincipal } from "@madarch/contract-ai";
import type { TranslationAiPort } from "./types.ts";

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
function requirePrincipal(getPrincipal?: () => RunPrincipal | undefined): RunPrincipal {
  const p = getPrincipal?.();
  if (!p || ![p.runId, p.automationId, p.workspaceId, p.principalId, p.expiresAt].every(nonEmpty))
    throw new AiError("forbidden", "AI translation requires Automation RunPrincipal");
  const expMs = Date.parse(p.expiresAt);
  if (!Number.isFinite(expMs) || expMs <= Date.now())
    throw new AiError("access_revoked", "AI translation RunPrincipal expired");
  return p;
}
export function createAiTranslationPort(
  ai: Ai | undefined,
  getPrincipal?: () => RunPrincipal | undefined,
): TranslationAiPort {
  return {
    isEnabled: (principal) => Boolean(ai && (principal ?? getPrincipal?.())),
    async translate(request, signal, suppliedPrincipal) {
      if (!ai) throw new Error("AI translation port is disabled");
      const principal = requirePrincipal(() => suppliedPrincipal ?? getPrincipal?.());
      const ac = signal ?? new AbortController().signal;
      const session = await ai.open(
        {
          runId: principal.runId,
          automationId: principal.automationId,
          goal: "Translate requested entries preserving placeholders, plural forms, and protected glossary terms. Return JSON { translations: Record<string, string> }.",
          context: { ...request },
          tools: [],
          principal,
        },
        ac,
      );
      try {
        const chunks: string[] = [];
        const result = await session.run(
          {
            onEvent(ev: AiRunEvent) {
              if (ev.kind === "message" && typeof ev.text === "string") chunks.push(ev.text);
            },
          },
          ac,
        );
        if (result.outcome !== "completed") throw new Error(`AI translation ${result.outcome}`);
        const parsed = JSON.parse(chunks.join("")) as { translations?: Record<string, string> };
        return { translations: parsed.translations ?? {} };
      } finally {
        await session.close().catch(() => undefined);
      }
    },
  };
}
