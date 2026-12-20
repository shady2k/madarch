import { AiError, type AiBudget, type AiProvider, type AiProviderSession, type AiStore } from "@madarch/contract-ai";
import type { AccessSnapshot, AiHost } from "./access.ts";

export interface SessionRuntime {
  readonly host: AiHost;
  readonly store: AiStore | undefined;
  readonly providers: ReadonlyMap<string, AiProvider>;
  readonly lifecycle: AbortSignal;
}
export type SessionState = {
  readonly consumerId: string;
  readonly requestId: string;
  readonly snap: AccessSnapshot;
  readonly budget: AiBudget;
  readonly store: AiStore;
  readonly host: AiHost;
  readonly provider: AiProviderSession;
  readonly signal: AbortSignal;
  readonly tools: ReadonlySet<string>;
  turnsUsed: number;
  tokensUsed: number;
  stopped: boolean;
  closed: boolean;
};
export async function closeProvider(provider: AiProviderSession): Promise<void> {
  try {
    await provider.close();
  } catch {
    throw new AiError("provider_error", "AI provider close failed");
  }
}
