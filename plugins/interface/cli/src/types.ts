import type { ExtensionPoint, Logger } from "@madarch/plugin-api";
import type { OperationDescriptor, Operations } from "@madarch/contract-operations";
type CliHealth = Readonly<{ live: boolean; ready: boolean }>;
export interface CliObservability {
  logger(traceId: string, spanId: string): Logger;
  logs: ExtensionPoint<(entry: { message: string; fields: Readonly<Record<string, unknown>> }) => void>;
  metric(name: string): number;
}
export type CliResult = Readonly<{ exitCode: number; format?: "text"; output: unknown }>;
export interface CliRuntime {
  readonly health?: () => CliHealth;
  readonly observability?: CliObservability;
  readonly operations?: Operations;
  readonly client?: (url?: string) => Remote;
  readonly connect?: (url?: string) => Promise<unknown>;
  readonly mcp?: (url?: string) => Promise<void>;
}
export type Remote = {
  list(): Promise<readonly string[]>;
  describe(name: string): Promise<OperationDescriptor | undefined>;
  invoke: Operations["invoke"];
  health(): Promise<CliHealth>;
};
export type ParseSink = { result?: CliResult; out: string; err: string };
export interface Cli {
  run(args: readonly string[], signal?: AbortSignal): Promise<CliResult>;
}
export type CliOptions = Required<Pick<CliRuntime, "health" | "observability">>;
