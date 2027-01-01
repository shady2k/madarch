import type { ServiceToken } from "@madarch/plugin-api";
type Rec = Readonly<Record<string, unknown>>;
type Opt<T> = { readonly [K in keyof T]?: T[K] };
type Tokens = Opt<{ inputTokens: number; outputTokens: number }>;
export type AiBudget = { readonly maxTokens: number; readonly timeoutMs: number; readonly maxTurns?: number };
export type AiTool = {
  readonly name: string;
  readonly description: string;
  readonly parameters?: Rec;
  readonly mode?: "read" | "write";
};
export interface RunPrincipal {
  readonly runId: string;
  readonly workspaceId: string;
  readonly automationId: string;
  readonly principalId: string;
  readonly expiresAt: string;
  readonly allowedOperations: readonly string[];
  readonly writeOperations: readonly string[];
}
export type AiUsageStatus = "complete" | "partial" | "unknown";
export type AiUsageMode = "delta" | "cumulative";
export interface AiUsageSample extends Tokens {
  readonly scope: "run";
  readonly sequence: number;
  readonly source: string;
  readonly mode: AiUsageMode;
  readonly totalTokens: number;
}
export interface AiContextWindow {
  readonly used: number;
  readonly size: number;
}
export interface AiUsage extends Tokens {
  readonly status: AiUsageStatus;
  readonly totalTokens: number | null;
  readonly samples?: readonly AiUsageSample[];
  readonly invalidUpdates?: number;
  readonly overshoot?: number;
  readonly contextWindow?: AiContextWindow;
}
export type AiRunOutcome = "completed" | "failed" | "cancelled";
type ProgKind = "started" | "message" | "thought" | "tool-call" | "tool-update" | "usage";
export type AiEventKind = ProgKind | AiRunOutcome;
export type AiAuditReceipt = { readonly runId: string; readonly actorId: string; readonly tool: string } & {
  readonly args: Rec;
  readonly resultDigest: string;
  readonly timestamp: string;
};
type EvBody = Opt<{ text: string; callId: string; tool: string; status: string; input: unknown; output: unknown }>;
type EvMeta = Opt<{
  usage: AiUsageSample;
  contextWindow: AiContextWindow;
  outcome: AiRunOutcome;
  reason: string;
  receipt: AiAuditReceipt;
}>;
export type AiRunEvent = {
  readonly runId: string;
  readonly sequence: number;
  readonly kind: AiEventKind;
  readonly timestamp: string;
} & EvBody &
  EvMeta;
export interface AiRunObserver {
  onEvent(event: AiRunEvent): void | Promise<void>;
}
export type AiRunResult = {
  readonly runId: string;
  readonly outcome: AiRunOutcome;
  readonly usage: AiUsage;
  readonly finalSequence: number;
} & Opt<{ reason: string; metadata: Rec }>;
type LifeErr = "cancelled" | "access_revoked" | "cleanup_failed" | "session_busy" | "session_closed";
type RunErr = "ai_disabled" | "forbidden" | "invalid_budget" | "budget_exceeded" | "usage_unknown";
type IoErr = "provider_unavailable" | "protocol_error" | "transport_error" | "observer_error" | "provider_error";
export type AiErrorCode = LifeErr | RunErr | IoErr;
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
export type AiToolExecutor = (
  c: { readonly runId: string; readonly tool: string; readonly args: Rec },
  s: AbortSignal,
) => Promise<unknown>;
export interface AiToolGateway {
  readonly runId: string;
  readonly tools: readonly AiTool[];
  call(
    tool: string,
    args: Rec,
    s: AbortSignal,
  ): Promise<{ readonly output: unknown; readonly receipt?: AiAuditReceipt }>;
  revoke(reason?: string): void;
  isRevoked(): boolean;
  toJSON(): string;
}
type RunBase = { readonly runId: string; readonly goal: string; readonly tools: readonly AiTool[] };
export type AiOpenInput = RunBase &
  Opt<{
    sessionId: string;
    automationId: string;
    context: Rec;
    budget: Partial<AiBudget>;
    principal: RunPrincipal;
    executeTool: AiToolExecutor;
    onToolDenied: (reason: string) => void;
    recordThoughts: boolean;
  }>;
export interface AiProviderSession {
  run(observer: AiRunObserver, signal: AbortSignal): Promise<AiRunResult>;
  notify?(message: string): Promise<void>;
  cancel(reason?: string): Promise<void>;
  close(): Promise<void>;
}
export interface AiSession extends AiProviderSession {
  readonly runId: string;
  readonly signal: AbortSignal;
}
export interface Ai {
  open(input: AiOpenInput, signal: AbortSignal): Promise<AiSession>;
  isAvailable?(workspaceId: string, signal: AbortSignal): Promise<boolean>;
}
export type AiProviderOpenInput = RunBase & { readonly profileId: string; readonly context: Rec } & Opt<{
    model: string;
    thoughtLevel: string;
    budget: AiBudget;
    mcpGrant: AiToolGateway;
  }>;
export interface AiProvider {
  readonly driverId: string;
  listProfiles?(signal: AbortSignal, refresh?: boolean): Promise<readonly AiProfile[]>;
  getConfigOptions?(profileId: string, signal: AbortSignal): Promise<AiConfigOptions>;
  open(input: AiProviderOpenInput, signal: AbortSignal): Promise<AiProviderSession>;
}
export type AiPolicy = { readonly workspaceId: string; readonly enabled: boolean } & Opt<{
  profileId: string;
  driverId: string;
  presetId: string;
  model: string;
  thoughtLevel: string;
  maxTurns: number;
  maxTokens: number;
  timeoutMs: number;
}>;
export type AiConfigOption = Readonly<{ readonly value: string; readonly label?: string }>;
export type AiConfigOptions = Readonly<{
  readonly profileId: string;
  readonly model: readonly AiConfigOption[];
  readonly thoughtLevel: readonly AiConfigOption[];
}>;
export type AiProviderStatus = "connected" | "not_installed" | "unavailable";
export type AiProfileSource = "env" | "auto";
export interface AiProfile {
  readonly id: string;
  readonly label: string;
  /** Diagnostic command only; never includes environment variables or secrets. */
  readonly command: string;
  readonly status?: AiProviderStatus;
  readonly source?: AiProfileSource;
}
export interface AiPreset {
  readonly id: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly profileId: string;
  readonly model?: string;
  readonly thoughtLevel?: string;
  readonly timeoutMs: number;
  readonly maxTurns?: number;
}
export interface AiSettingsService {
  listProfiles(signal: AbortSignal): Promise<readonly AiProfile[]>;
  getConfigOptions(profileId: string, signal: AbortSignal): Promise<AiConfigOptions>;
  checkConnection(profileId: string, signal: AbortSignal): Promise<boolean>;
  loadPolicy(workspaceId: string, signal: AbortSignal): Promise<AiPolicy | undefined>;
  savePolicy(policy: AiPolicy, signal: AbortSignal): Promise<void>;
}
export type AiReserveInput = {
  readonly workspaceId: string;
  readonly consumerId: string;
  readonly requestId: string;
  readonly reservationId: string;
  readonly tokens: number;
  readonly limitTokens: number;
};
export type AiReserveResult = { readonly outcome: "reserved" | "exceeded"; readonly remainingTokens: number };
export type AiSettleInput = { readonly workspaceId: string; readonly reservationId: string; readonly usage: AiUsage };
export interface AiStore {
  loadPolicy(ws: string, s: AbortSignal): Promise<AiPolicy | undefined>;
  savePolicy?(policy: AiPolicy, s: AbortSignal): Promise<void>;
  listPresets?(ws: string, s: AbortSignal): Promise<readonly AiPreset[]>;
  savePreset?(preset: AiPreset, s: AbortSignal): Promise<void>;
  deletePreset?(ws: string, presetId: string, s: AbortSignal): Promise<void>;
  reserve(i: AiReserveInput, s: AbortSignal): Promise<AiReserveResult>;
  settle(i: AiSettleInput, s: AbortSignal): Promise<void>;
}
const VALID_ID = /^[a-z0-9][a-z0-9._-]*$/i;
const assertId = (k: string, v: string) => {
  const id = v.trim();
  if (!VALID_ID.test(id) || /\.v\d+$/i.test(id)) throw new Error(`Invalid AI ${k} ID: ${v}`);
  return id;
};
export const aiStore: ServiceToken<AiStore> = { name: "ai.store", version: "1.0.0" };
export const aiFor = (id: string): ServiceToken<Ai> => ({
  name: `ai.use.${assertId("consumer", id)}`,
  version: "1.0.0",
});
export const aiProvider = (id: string): ServiceToken<AiProvider> => ({
  name: `ai.provider.${assertId("driver", id)}`,
  version: "1.0.0",
});
