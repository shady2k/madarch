import type { ExtensionPoint, Logger } from "@madarch/plugin-api";
import type { OperationDescriptor, Operations } from "@madarch/contract-operations";
type CliHealth = Readonly<{ live: boolean; ready: boolean }>;
export interface CliObservability {
  logger(traceId: string, spanId: string): Logger;
  logs: ExtensionPoint<(entry: { message: string; fields: Readonly<Record<string, unknown>> }) => void>;
  metric(name: string): number;
}
export type CliResult = Readonly<{
  exitCode: number;
  format?: "text";
  stream?: "stdout" | "stderr";
  output: unknown;
}>;
export interface CliRuntime {
  readonly locale?: "en" | "ru";
  readonly health?: () => CliHealth;
  readonly observability?: CliObservability;
  readonly operations?: Operations;
  readonly client?: (url?: string) => Remote;
  readonly status?: (url?: string) => Promise<CliHealth>;
  readonly version?: string;
  readonly connect?: (url?: string, adapter?: "cli" | "mcp", name?: string) => Promise<unknown>;
  readonly mcp?: (url?: string) => Promise<void>;
}
export type Remote = {
  describeAll?(): Promise<readonly OperationDescriptor[]>;
  list(): Promise<readonly string[]>;
  describe(name: string): Promise<OperationDescriptor | undefined>;
  invoke: Operations["invoke"];
};
export type ParseSink = { result?: CliResult; out: string; err: string };
