import {
  AiError,
  type AiBudget,
  type AiProvider,
  type AiProviderSession,
  type AiSession,
  type AiStore,
  type AiTurnInput,
  type AiTurnResult,
} from "@madarch/contract-ai";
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
  readonly sessionAc: AbortController;
  readonly deadline: AbortSignal;
  readonly lifecycle: AbortSignal;
  readonly signal: AbortSignal;
  readonly tools: ReadonlySet<string>;
  readonly unsubscribe: () => void;
  turnsUsed: number;
  tokensUsed: number;
  seq: number;
  stopped: boolean;
  closed: boolean;
};

export function createSessionHandle(
  rt: SessionRuntime,
  init: Pick<
    SessionState,
    "consumerId" | "requestId" | "snap" | "budget" | "store" | "provider" | "sessionAc" | "deadline" | "unsubscribe" | "tools"
  >,
  onTurn: (st: SessionState, input: AiTurnInput, signal: AbortSignal) => Promise<AiTurnResult>,
  onRun: (
    st: SessionState,
    initialText: string,
    handlers: Parameters<NonNullable<AiSession["run"]>>[1],
    signal: AbortSignal,
  ) => Promise<void>,
): AiSession {
  const signal = AbortSignal.any([rt.lifecycle, init.snap.signal, init.sessionAc.signal, init.deadline]);
  const st: SessionState = {
    ...init,
    host: rt.host,
    lifecycle: rt.lifecycle,
    signal,
    turnsUsed: 0,
    tokensUsed: 0,
    seq: 0,
    stopped: false,
    closed: false,
  };
  return {
    signal,
    turn: (turnInput, turnSignal) => onTurn(st, turnInput, turnSignal),
    run: (initialText, handlers, runSignal) => onRun(st, initialText, handlers, runSignal),
    async close() {
      if (st.closed) return;
      st.closed = true;
      st.unsubscribe();
      st.sessionAc.abort(new AiError("cancelled", "AI session closed"));
      await closeProvider(st.provider);
    },
  };
}

export async function closeProvider(provider: AiProviderSession): Promise<void> {
  try {
    await provider.close();
  } catch {
    throw new AiError("provider_error", "AI provider close failed");
  }
}
