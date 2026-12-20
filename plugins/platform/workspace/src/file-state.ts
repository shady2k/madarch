import fs from "node:fs";
import path from "node:path";

export interface RawWorkspaceRecord {
  readonly id: string;
  readonly name: string;
  readonly template?: string;
  readonly contentLanguage?: string;
  readonly plugins: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly compositionVersion?: 1;
}

interface DiskState {
  lastWorkspaceId: string | null;
  workspaces: RawWorkspaceRecord[];
}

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

export function readState(file: string): DiskState {
  if (!fs.existsSync(file)) return { lastWorkspaceId: null, workspaces: [] };
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<DiskState>;
  const workspaces = Array.isArray(raw.workspaces) ? raw.workspaces : [];
  return { lastWorkspaceId: typeof raw.lastWorkspaceId === "string" ? raw.lastWorkspaceId : null, workspaces };
}

export function writeState(file: string, state: DiskState): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}

export function writeLocked<T>(file: string, write: () => T): T {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  // Exclusive creation makes a competing process fail before reading the state to update.
  fs.mkdirSync(lock);
  try {
    return write();
  } finally {
    fs.rmdirSync(lock);
  }
}
