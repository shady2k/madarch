import { workspaceState, type WorkspaceDiskState, type WorkspaceStateStore } from "@madarch/contract-workspace-state";
import type { Plugin } from "@madarch/plugin-api";
import fs from "node:fs";
import path from "node:path";

const DEFAULT_STALE_LOCK_MS = 30_000;

interface LockOwner {
  readonly pid: number;
  readonly createdAt: number;
}

const OWNER_FILE = "owner.json";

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

function writeLocked<T>(file: string, work: () => T, staleMs = DEFAULT_STALE_LOCK_MS): T {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  acquireLock(lock, staleMs);
  try {
    return work();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

function readState(file: string): WorkspaceDiskState {
  if (!fs.existsSync(file)) return { lastWorkspaceId: null, workspaces: [] };
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<WorkspaceDiskState>;
  const workspaces = Array.isArray(raw.workspaces) ? raw.workspaces : [];
  return {
    lastWorkspaceId: typeof raw.lastWorkspaceId === "string" ? raw.lastWorkspaceId : null,
    workspaces,
    ...(raw.sources ? { sources: raw.sources } : {}),
  };
}

function writeState(file: string, state: WorkspaceDiskState): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}

const store = (staleMs: number): WorkspaceStateStore => ({
  read: (file) => readState(file),
  transact: (file, change) =>
    writeLocked(
      file,
      () => {
        const state = readState(file);
        const result = change(state);
        writeState(file, state);
        return result;
      },
      staleMs,
    ),
});

export { createPostgresWorkspaceStorage, type PostgresWorkspaceStorageOptions } from "./postgres-store.ts";
export {
  createWorkspaceSettings,
  migrateWorkspaceSettings,
  readOptionalWorkspaceSettings,
  readWorkspaceSettings,
  updateWorkspaceSettings,
} from "./postgres-settings.ts";

export function createWorkspaceStorage(staleMs = DEFAULT_STALE_LOCK_MS) {
  const storage = store(staleMs);
  const plugin: Plugin = {
    manifest: {
      version: "0.1.0",
      id: "workspace-storage",
      requires: [],
      provides: [workspaceState],
    },
    setup(ctx) {
      ctx.provide(workspaceState, storage);
    },
  };
  return { plugin, storage };
}
