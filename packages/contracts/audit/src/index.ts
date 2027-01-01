export type Actor = Readonly<{ kind: "user" | "agent" | "automation" | "system"; id: string; name: string }>;

export type Via =
  | "web"
  | "cli"
  | "mcp"
  | "webhook"
  | "system"
  | "automation:manual"
  | "automation:event"
  | "automation:schedule";

export type GrantedScope = Readonly<{
  permissions: readonly string[];
  actions?: readonly string[];
  types?: readonly string[];
  allowedOperations?: readonly string[];
  writeOperations?: readonly string[];
  expiresAt?: string;
}>;

/** A record of authority at the time of the action, never a grant of authority. */
export type Audit = Readonly<{
  actor: Actor;
  via: Via;
  issuedBy?: string;
  effectivePrincipal: Readonly<{ id: string; revision: string; scope: GrantedScope }>;
  causedBy?: Readonly<{ eventId: string; actor: Actor; via: Via }>;
  runId?: string;
}>;

export type SafeJson = string | number | boolean | null | readonly SafeJson[] | { readonly [key: string]: SafeJson };

// Persisted receipts can outlive the operation that emitted them. This is presentation metadata, not registration.
const historicalReceiptIssueFamilies: ReadonlyMap<string, "evidence"> = new Map([["graph.apply-evidence", "evidence"]]);

export function historicalReceiptIssueFamily(operation: string): "evidence" | undefined {
  return historicalReceiptIssueFamilies.get(operation);
}

/** An operation owner reports the semantic target after planning the invocation. */
export type AuditTarget =
  | { readonly kind: "object"; readonly id: string; readonly entityType: string }
  | { readonly kind: "batch"; readonly count: number };

export type AuditRunResult = {
  readonly id: string;
  readonly status: "completed" | "partial" | "failed" | "cancelled";
};
