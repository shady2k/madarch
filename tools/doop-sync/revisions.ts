import type { ManifestComponent, SnapshotComponent } from "./types.ts";

export type RevisionMismatch = { id: string; plugin: string; approvedRevision: string; snapshotRevision: string };
export type RevisionWarningKind =
  | "matches_snapshot_revision"
  | "uniform_export_timestamp"
  | "uniform_component_revision";

export type RevisionWarning = {
  kind: RevisionWarningKind;
  revision: string;
  componentCount: number;
  message: string;
};

const SNAPSHOT_PREFIX_RE = /^(?:snapshot|export)[-_]/i;
const ISO_STAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

export function normalizeRevision(value: string | number | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text.length > 0 ? text : null;
}

export function checkRevision(comp: SnapshotComponent, entry: ManifestComponent, out: RevisionMismatch[]): void {
  if (entry.approvedRevision === null) return;
  const snapRev = normalizeRevision(comp.revision) ?? "<missing>";
  if (snapRev !== entry.approvedRevision) {
    out.push({
      id: comp.id,
      plugin: entry.plugin,
      approvedRevision: entry.approvedRevision,
      snapshotRevision: snapRev,
    });
  }
}

export function looksLikeExportTimestamp(revision: string): boolean {
  return SNAPSHOT_PREFIX_RE.test(revision) || ISO_STAMP_RE.test(revision);
}

function uniformComponentRevision(components: readonly SnapshotComponent[]): string | null {
  if (components.length < 2) return null;
  const first = normalizeRevision(components[0]?.revision);
  if (first === null) return null;
  for (let i = 1; i < components.length; i += 1) {
    if (normalizeRevision(components[i]?.revision) !== first) return null;
  }
  return first;
}

export function detectRevisionWarnings(
  components: readonly SnapshotComponent[],
  snapshotRevision: string | number | null | undefined,
): RevisionWarning[] {
  const uniform = uniformComponentRevision(components);
  if (uniform === null) return [];
  const count = components.length;
  const snapRev = normalizeRevision(snapshotRevision);
  if (snapRev !== null && uniform === snapRev) {
    return [
      {
        kind: "matches_snapshot_revision",
        revision: uniform,
        componentCount: count,
        message: `All ${String(count)} components share snapshot revision "${uniform}" instead of per-component revisions`,
      },
    ];
  }
  if (looksLikeExportTimestamp(uniform)) {
    return [
      {
        kind: "uniform_export_timestamp",
        revision: uniform,
        componentCount: count,
        message: `All ${String(count)} components share export timestamp "${uniform}" instead of per-component revisions`,
      },
    ];
  }
  if (count >= 3) {
    return [
      {
        kind: "uniform_component_revision",
        revision: uniform,
        componentCount: count,
        message: `All ${String(count)} components report identical revision "${uniform}"; verify per-component revisions`,
      },
    ];
  }
  return [];
}
