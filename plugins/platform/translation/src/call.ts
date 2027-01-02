import type { Operations } from "@madarch/contract-operations";
import type { RunPrincipal } from "@madarch/contract-ai";

export interface OperationCatalog {
  list(): readonly string[];
  invoke: Operations["invoke"];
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
