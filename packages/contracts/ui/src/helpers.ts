import type { JsonValue } from "@madarch/contract-object";
import type { UiComponentContext } from "./runtime.ts";
export function hashHref(...path: string[]): string {
  return `#${path.map(encodeURIComponent).join("/")}`;
}

export function route(): string[] {
  const [path = ""] = location.hash.slice(1).split("?", 1);
  return path.split("/").map(decodeURIComponent);
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export type JsonObject = { readonly [key: string]: JsonValue };

/** Narrows an already JSON-typed value to an object; strict counterpart of `record`. */
export function jsonObject(value: JsonValue | undefined): JsonObject | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : undefined;
}

export function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "—";
  return JSON.stringify(value, undefined, 2);
}

export function cn(...parts: readonly (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

export const FACET_CLASSES = {
  arch: "border border-[var(--facet-arch-line)] bg-[var(--facet-arch-soft)] text-[var(--facet-arch)]",
  code: "border border-[var(--facet-code-line)] bg-[var(--facet-code-soft)] text-[var(--facet-code)]",
  proc: "border border-[var(--facet-proc-line)] bg-[var(--facet-proc-soft)] text-[var(--facet-proc)]",
  key: "border border-[var(--facet-key-line)] bg-[var(--facet-key-soft)] text-[var(--facet-key)]",
  attention: "border border-[var(--facet-risk-line)] bg-[var(--facet-risk-soft)] text-[var(--facet-risk)]",
} as const;

export type UiFacet = keyof typeof FACET_CLASSES;

const FACET_GROUPS: Readonly<Record<string, UiFacet>> = {
  tasks: "proc",
  rnd: "key",
  organization: "proc",
  documentation: "key",
  infrastructure: "arch",
  architecture: "arch",
  structure: "arch",
  code: "code",
  data: "code",
  operations: "proc",
  delivery: "proc",
  history: "proc",
  strategy: "key",
  understand: "key",
  requirements: "key",
  quality: "attention",
  security: "attention",
  privacy: "attention",
  resilience: "attention",
};

export function facetForGroup(name: string | null | undefined): UiFacet | undefined {
  return name == null || name === "" ? undefined : FACET_GROUPS[name.split(".")[0] ?? ""];
}

let fallbackSequence = 0;

/** Generate a write correlation ID, including on ordinary HTTP. Not an authentication token. */
export function createRequestId(): string {
  const { crypto: source } = globalThis as { readonly crypto?: Crypto };
  if (typeof source?.getRandomValues === "function") {
    const bytes = source.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  return `local-${Date.now().toString(36)}-${(++fallbackSequence).toString(36)}-${Math.random().toString(36).slice(2)}`;
}

type HelperValue = string | number | boolean | null | undefined | readonly HelperValue[] | { readonly [key: string]: HelperValue };

function hasWriteConflict(problems: HelperValue): boolean {
  return (
    Array.isArray(problems) &&
    problems.some((problem: HelperValue) => {
      const code = record(problem)?.code;
      return code === "version_conflict" || code === "fragment_conflict";
    })
  );
}

function formWriteOutcome(result: HelperValue): "committed" | "rolled_back" | "conflict" | "unknown" {
  const receipt = record(result);
  if (!receipt) return "unknown";
  const outcome = receipt.outcome;
  if (outcome === "rolled_back") return hasWriteConflict(receipt.problems as HelperValue) ? "conflict" : outcome;
  if (outcome === "committed") return outcome;
  if (Object.hasOwn(receipt, "outcome")) return "unknown";
  return typeof record(receipt.entity)?.id === "string" ? "committed" : "unknown";
}

const rejectedWriteStatuses = new Set<number>([400, 403, 404, 415, 422]);

export async function invokeFormWrite(
  write: () => Promise<unknown>,
): Promise<"committed" | "rolled_back" | "rejected" | "conflict" | "unknown"> {
  try {
    return formWriteOutcome((await write()) as HelperValue);
  } catch (error) {
    const status = record(error)?.status;
    if (status === 409) return "conflict";
    return typeof status === "number" && rejectedWriteStatuses.has(status) ? "rejected" : "unknown";
  }
}

/** Platform provenance fields, independent of the entity collection carrying them. */
const PROVENANCE_FIELDS = {
  source: "source",
  commit: "commit",
  commitSha: "commitSha",
  verifiedAt: "verifiedAt",
  legacyVerifiedAt: "verified_at",
} as const;

type HelperRecord = Record<string, HelperValue>;

function expandProvenanceSources(sources: readonly (HelperRecord | undefined)[]): (HelperRecord | undefined)[] {
  const expanded: (HelperRecord | undefined)[] = [];
  for (const src of sources) {
    if (!src) continue;
    const ev = record(src.evidence);
    if (ev) expanded.push(ev as HelperRecord);
    expanded.push(src);
    const prov = record(src.provenance);
    if (prov) expanded.push(prov as HelperRecord);
  }
  return expanded;
}

export function provenanceProps(entity: Readonly<Record<string, unknown>>) {
  const info = readProvenance([entity]);
  const merged: Record<string, string> = {};
  if (info.source) merged.source = info.source;
  if (info.commit) merged.commit = info.commit;
  if (info.verifiedAt) merged.verifiedAt = info.verifiedAt;
  if (Object.keys(merged).length > 0) return merged;
  const origin = entity.origin;
  if (typeof origin === "string" && origin.trim().length > 0) return {};
  if (readStr(expandProvenanceSources([entity as HelperRecord]), [PROVENANCE_FIELDS.source]) === "unknown") return {};
  return undefined;
}

function readStr(sources: readonly (HelperRecord | undefined)[], keys: readonly string[]): string {
  for (const src of sources) {
    if (!src) continue;
    for (const key of keys) {
      const val = src[key];
      if (typeof val === "string" && val.trim()) return val.trim();
    }
  }
  return "";
}

export function readProvenance(sources: readonly (Record<string, unknown> | undefined)[]) {
  const { source, commit, commitSha, verifiedAt, legacyVerifiedAt } = PROVENANCE_FIELDS;
  const expanded = expandProvenanceSources(sources as readonly (HelperRecord | undefined)[]);
  const sourceName = readStr(expanded, [source]);
  return {
    source: sourceName === "unknown" ? "" : sourceName,
    commit: readStr(expanded, [commit, commitSha]),
    verifiedAt: readStr(expanded, [verifiedAt, legacyVerifiedAt]),
    freshness: readStr(expanded, ["freshness"]),
    term: readStr(expanded, ["term"]),
    definition: readStr(expanded, ["definition"]),
  };
}

function runStart(binding: NonNullable<NonNullable<UiComponentContext["props"]>["automations"]>) {
  return binding.operations?.run?.start;
}
function workflowId(
  node: NonNullable<UiComponentContext["pages"]>[number]["page"]["nodes"][number],
  names: ReadonlySet<string>,
) {
  const binding = node.props?.automations;
  if (!binding) return undefined;
  const workflow = binding.defaultWorkflow;
  const start = runStart(binding);
  return workflow && start && names.has(start) && names.has(workflow.operation) ? workflow.id : undefined;
}

/** The preset chooses the prominent workflow; consumers share its canonical route. */
export function fillTarget(context: UiComponentContext): string | undefined {
  const names = new Set(context.operations.map(({ name }) => name));
  for (const entry of context.pages ?? []) {
    for (const node of entry.page.nodes) {
      const id = workflowId(node, names);
      if (id) return `${entry.href}/${encodeURIComponent(id)}/run`;
    }
  }
  return undefined;
}
