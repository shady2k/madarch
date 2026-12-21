import type { ServiceToken } from "@madarch/plugin-api";

export interface AiBudget {
  readonly maxTurns: number;
  readonly maxTokens: number;
  readonly timeoutMs: number;
}

export interface AiTool {
  readonly name: string;
  readonly description: string;
  readonly parameters?: Readonly<Record<string, unknown>>;
}

export type AiTurnInput =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "toolResult"; readonly callId: string; readonly value: unknown };

export type AiTurnOutput =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "toolCall"; readonly callId: string; readonly name: string; readonly input: unknown };

export type AiUsage =
  | {
      readonly kind: "reported";
      readonly totalTokens: number;
      readonly inputTokens?: number;
      readonly outputTokens?: number;
    }
  | { readonly kind: "unknown" };

export interface AiTurnResult {
  readonly output: AiTurnOutput;
  readonly usage: AiUsage;
}

type AiErrorCode =
  | "ai_disabled"
  | "forbidden"
  | "invalid_budget"
  | "budget_exceeded"
  | "usage_unknown"
  | "unsupported_budget"
  | "provider_unavailable"
  | "cancelled"
  | "access_revoked"
  | "provider_error";

export class AiError extends Error {
  readonly code: AiErrorCode;
  readonly usage?: AiUsage;

  constructor(code: AiErrorCode, message: string, usage?: AiUsage) {
    super(message);
    this.name = "AiError";
    this.code = code;
    if (usage !== undefined) this.usage = usage;
  }
}

export interface AiOpenInput {
  readonly requestId: string;
  readonly instructions: string;
  readonly tools: readonly AiTool[];
  readonly budget?: Partial<AiBudget>;
}

export interface AiSession {
  readonly signal: AbortSignal;
  turn(input: AiTurnInput, signal: AbortSignal): Promise<AiTurnResult>;
  run?(
    initialText: string,
    handlers: {
      onToolCall(callId: string, name: string, input: unknown, signal: AbortSignal): Promise<unknown>;
      onText(text: string, signal: AbortSignal): Promise<string | undefined>;
      onStop?(reason: string): void;
    },
    signal: AbortSignal,
  ): Promise<void>;
  close(): Promise<void>;
}

export interface Ai {
  open(input: AiOpenInput, signal: AbortSignal): Promise<AiSession>;
}

export interface AiProviderOpenInput {
  readonly profileId: string;
  readonly instructions: string;
  readonly tools: readonly AiTool[];
}

export interface AiProviderSession {
  /** Remaining token budget before dispatch. The provider may report a higher cost for this turn. */
  turn(input: AiTurnInput, options: { readonly maxTotalTokens: number }, signal: AbortSignal): Promise<AiTurnResult>;
  close(): Promise<void>;
}

export interface AiProvider {
  readonly driverId: string;
  open(input: AiProviderOpenInput, signal: AbortSignal): Promise<AiProviderSession>;
}

export interface AiPolicy {
  readonly workspaceId: string;
  readonly enabled: boolean;
  readonly profileId?: string;
  readonly driverId?: string;
  readonly maxTurns?: number;
  readonly maxTokens?: number;
  readonly timeoutMs?: number;
}

export interface AiReserveInput {
  readonly workspaceId: string;
  readonly consumerId: string;
  readonly requestId: string;
  readonly reservationId: string;
  readonly tokens: number;
  readonly limitTokens: number;
}

export type AiReserveResult =
  | { readonly outcome: "reserved"; readonly remainingTokens: number }
  | { readonly outcome: "exceeded"; readonly remainingTokens: number };

export interface AiSettleInput {
  readonly workspaceId: string;
  readonly reservationId: string;
  readonly usage: AiUsage;
}

export interface AiStore {
  loadPolicy(workspaceId: string, signal: AbortSignal): Promise<AiPolicy | undefined>;
  reserve(input: AiReserveInput, signal: AbortSignal): Promise<AiReserveResult>;
  settle(input: AiSettleInput, signal: AbortSignal): Promise<void>;
}

const VALID_ID = /^[a-z0-9][a-z0-9._-]*$/i;

function assertId(kind: string, value: string): string {
  const id = value.trim();
  if (!VALID_ID.test(id) || /\.v\d+$/i.test(id)) throw new Error(`Invalid AI ${kind} ID: ${value}`);
  return id;
}

export const aiStore: ServiceToken<AiStore> = { name: "ai.store", version: "1.0.0" };

export function aiFor(consumerId: string): ServiceToken<Ai> {
  return { name: `ai.use.${assertId("consumer", consumerId)}`, version: "1.0.0" };
}

export function aiProvider(driverId: string): ServiceToken<AiProvider> {
  return { name: `ai.provider.${assertId("driver", driverId)}`, version: "1.0.0" };
}
