import fs from "node:fs";
import path from "node:path";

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

export function writeLocked<T>(file: string, work: () => T, staleMs = 30_000): T {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  acquireLock(lock, staleMs);
  try {
    return work();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}
