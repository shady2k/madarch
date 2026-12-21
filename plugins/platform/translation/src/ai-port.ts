import type { Ai, AiRunEvent } from "@madarch/contract-ai";
import type { TranslationAiPort } from "./types.ts";

export function createAiTranslationPort(ai: Ai | undefined): TranslationAiPort {
  return {
    isEnabled: () => Boolean(ai),
    async translate(request, signal) {
      if (!ai) throw new Error("AI translation port is disabled");
      const ac = signal ?? new AbortController().signal;
      const runId = `translation-${crypto.randomUUID()}`;
      const session = await ai.open(
        {
          runId,
          automationId: "translation",
          goal: "Translate requested entries preserving placeholders, plural forms, and protected glossary terms. Return JSON { translations: Record<string, string> }.",
          context: { ...request },
          tools: [],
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
