import type { RawWorkspaceRecord } from "@madarch/contract-workspace-state";

const SLUG_RE = /[^a-z0-9-]+/g;

export function slugify(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(SLUG_RE, "-")
      .replace(/^-+|-+$/g, "") || "workspace"
  );
}

export function uniqueId(base: string, existing: readonly RawWorkspaceRecord[]): string {
  const ids = new Set(existing.map((w) => w.id));
  if (!ids.has(base)) return base;
  for (let i = 2; i < 10_000; i++) {
    const candidate = `${base}-${String(i)}`;
    if (!ids.has(candidate)) return candidate;
  }
  return `${base}-${crypto.randomUUID().slice(0, 8)}`;
}
