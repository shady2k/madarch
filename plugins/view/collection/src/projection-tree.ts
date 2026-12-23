import type { PathGroup } from "./path-groups.ts";

type Row = Record<string, unknown>;

export interface Folder {
  readonly name: string;
  readonly label: string;
  readonly folders: Map<string, Folder>;
  readonly rows: Row[];
  count: number;
  weight: number;
}

function folder(name: string, label = name): Folder {
  return { name, label, folders: new Map(), rows: [], count: 0, weight: 0 };
}

export function measure(row: Row, field: string): number {
  const raw = row[field];
  const size = typeof raw === "number" || typeof raw === "string" ? Number(raw) : 0;
  return Number.isFinite(size) && size >= 0 ? size : 0;
}

const ensureChild = (root: Folder, id: string, label = id): Folder => {
  const child = root.folders.get(id) ?? folder(id, label);
  root.folders.set(id, child);
  return child;
};

export function buildTree(
  rows: readonly Row[],
  path: string,
  field: string,
  groups?: ReadonlyMap<string, PathGroup>,
): Folder {
  const root = folder("");
  for (const row of rows) {
    const weight = measure(row, field);
    const g = groups?.get(String(row.id));
    const parent = g ? ensureChild(root, g.id, g.label) : root;
    const value = row[path];
    const parts = typeof value === "string" && (!groups || parent !== root) ? value.split("/").filter(Boolean) : [];
    if (parent !== root) {
      root.count++;
      root.weight += weight;
    }
    addPath(parent, row, parts, weight);
  }
  return root;
}

function addPath(root: Folder, row: Row, parts: string[], weight: number): void {
  let parent = root;
  parent.count++;
  parent.weight += weight;
  for (const segment of parts.slice(0, -1)) {
    const child = ensureChild(parent, segment);
    child.count++;
    child.weight += weight;
    parent = child;
  }
  parent.rows.push(row);
}

const SPANS = [
  "col-span-1",
  "col-span-2",
  "col-span-3",
  "col-span-4",
  "col-span-5",
  "col-span-6",
  "col-span-7",
  "col-span-8",
  "col-span-9",
  "col-span-10",
  "col-span-11",
  "col-span-12",
];

export function tileSpan(weight: number, total: number): string {
  const units = total > 0 ? Math.round((12 * weight) / total) : 1;
  return SPANS[Math.max(0, Math.min(11, units - 1))] ?? "col-span-1";
}
