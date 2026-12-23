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

export function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "—";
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

function formWriteOutcome(result: unknown): "committed" | "rolled_back" | "unknown" {
  const receipt = record(result);
  if (!receipt) return "unknown";
  const outcome = receipt.outcome;
  if (outcome === "rolled_back" || outcome === "committed") return outcome;
  if (Object.hasOwn(receipt, "outcome")) return "unknown";
  return typeof record(receipt.entity)?.id === "string" ? "committed" : "unknown";
}

const rejectedWriteStatuses = new Set<unknown>([400, 403, 404, 415, 422]);

export async function invokeFormWrite(
  write: () => Promise<unknown>,
): Promise<"committed" | "rolled_back" | "rejected" | "unknown"> {
  try {
    return formWriteOutcome(await write());
  } catch (error) {
    return rejectedWriteStatuses.has(record(error)?.status) ? "rejected" : "unknown";
  }
}

/** Platform provenance fields, independent of the entity collection carrying them. */
const PROVENANCE_FIELDS = {
  source: "source",
  commit: "commit",
  verifiedAt: "verifiedAt",
  legacyVerifiedAt: "verified_at",
} as const;

export function provenanceProps(entity: Readonly<Record<string, unknown>>) {
  const nested = record(entity.provenance);
  const fields = Object.values(PROVENANCE_FIELDS);
  if (![...fields, "origin"].some((key) => typeof entity[key] === "string" || typeof nested?.[key] === "string"))
    return undefined;
  const merged = { ...nested, ...entity };
  return Object.fromEntries(fields.map((key) => [key, merged[key]]));
}

function readStr(sources: readonly (Record<string, unknown> | undefined)[], keys: readonly string[]): string {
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
  const { source, commit, verifiedAt, legacyVerifiedAt } = PROVENANCE_FIELDS;
  return {
    source: readStr(sources, [source]),
    commit: readStr(sources, [commit]),
    verifiedAt: readStr(sources, [verifiedAt, legacyVerifiedAt]),
    freshness: readStr(sources, ["freshness"]),
    term: readStr(sources, ["term"]),
    definition: readStr(sources, ["definition"]),
  };
}

function startOp(props: Readonly<Record<string, unknown>> | undefined): string | undefined {
  const value = record(record(record(props?.automations)?.operations)?.run)?.start;
  return typeof value === "string" ? value : undefined;
}

export function fillTarget(context: UiComponentContext): string | undefined {
  const available = new Set(context.operations.map(({ name }) => name));
  const page = (context.pages ?? []).find((entry) =>
    entry.page.nodes.some((node) => available.has(startOp(node.props) ?? "")),
  );
  return page?.href;
}
