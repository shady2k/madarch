import fs from "node:fs";
import path from "node:path";

export interface RawWorkspaceRecord {
  readonly id: string;
  readonly name: string;
  readonly template?: string;
  readonly contentLanguage?: string;
  readonly translationLanguages?: readonly string[];
  readonly plugins: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly compositionVersion?: 1;
}

interface DiskState {
  lastWorkspaceId: string | null;
  workspaces: RawWorkspaceRecord[];
}

interface LockOwner {
  readonly pid: number;
  readonly createdAt: number;
}

const SLUG_RE = /[^a-z0-9-]+/g;
const DEFAULT_STALE_LOCK_MS = 30_000;
const OWNER_FILE = "owner.json";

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

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function readLockOwner(lock: string): LockOwner | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(lock, OWNER_FILE), "utf8")) as Partial<LockOwner>;
    if (typeof raw.pid === "number" && Number.isInteger(raw.pid) && raw.pid > 0 && typeof raw.createdAt === "number") {
      return { pid: raw.pid, createdAt: raw.createdAt };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function isStaleLock(lock: string, staleMs: number): boolean {
  const owner = readLockOwner(lock);
  if (owner) return !isProcessAlive(owner.pid);
  try {
    return Date.now() - fs.statSync(lock).mtimeMs >= staleMs;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

function reclaimStaleLock(lock: string): void {
  const tombstone = `${lock}.stale.${crypto.randomUUID()}`;
  try {
    fs.renameSync(lock, tombstone);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return;
  }
  fs.rmSync(tombstone, { recursive: true, force: true });
}

function writeOwner(lock: string): void {
  const owner: LockOwner = { pid: process.pid, createdAt: Date.now() };
  try {
    fs.writeFileSync(path.join(lock, OWNER_FILE), JSON.stringify(owner), "utf8");
  } catch (error) {
    fs.rmSync(lock, { recursive: true, force: true });
    throw error;
  }
}

function acquireLock(lock: string, staleMs: number): void {
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !isStaleLock(lock, staleMs)) throw error;
    reclaimStaleLock(lock);
    fs.mkdirSync(lock);
  }
  writeOwner(lock);
}

export function writeLocked<T>(file: string, write: () => T, staleMs = DEFAULT_STALE_LOCK_MS): T {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  // Exclusive creation makes a competing process fail before reading the state to update.
  acquireLock(lock, staleMs);
  try {
    return write();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}
