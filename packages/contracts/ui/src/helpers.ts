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

export function writeOutcome(value: unknown): "committed" | "rolled_back" | "unknown" {
  const receipt = record(value);
  if (!receipt || !Object.hasOwn(receipt, "outcome") || receipt.outcome === "committed") return "committed";
  return receipt.outcome === "rolled_back" ? "rolled_back" : "unknown";
}
