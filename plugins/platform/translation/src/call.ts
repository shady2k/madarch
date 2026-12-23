import type { RunPrincipal } from "@madarch/contract-ai";

export interface OperationCatalog {
  list(): readonly string[];
  invoke(name: string, input: unknown, signal?: AbortSignal): Promise<unknown>;
}

export interface GraphCallContext {
  readonly entityType?: string;
  readonly sourceLang?: string;
  readonly translationLanguages?: readonly string[];
  readonly requestId?: string;
  readonly sourceVersion?: number;
  readonly principal?: RunPrincipal;
  readonly signal?: AbortSignal;
  readonly operations?: OperationCatalog;
  readonly invoke?: OperationCatalog["invoke"];
}
