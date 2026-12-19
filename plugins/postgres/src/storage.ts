import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool, PoolClient } from "pg";
import type { Storage } from "@madarch/contract-storage";

const MIGRATIONS_DDL =
  "CREATE TABLE IF NOT EXISTS madarch_migrations (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())";

const isAborted = (signal: AbortSignal): boolean => signal.aborted;

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("Transaction aborted");
}

function connectClient(pool: Pool, signal: AbortSignal): Promise<PoolClient> {
  if (isAborted(signal)) return Promise.reject(abortError(signal));
  return new Promise<PoolClient>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      reject(abortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    pool.connect().then(
      (client) => {
        signal.removeEventListener("abort", onAbort);
        if (settled) {
          client.release();
          return;
        }
        settled = true;
        resolve(client);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        if (settled) return;
        settled = true;
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

async function readBackendPid(client: PoolClient): Promise<number | null> {
  const res = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
  return res.rows[0]?.pid ?? null;
}

function cancelBackend(pool: Pool, pid: number): void {
  void pool.query("SELECT pg_cancel_backend($1)", [pid]).catch(() => undefined);
}

async function runWithClient<T>(
  pool: Pool,
  signal: AbortSignal,
  work: (client: PoolClient, tx: unknown) => Promise<T>,
): Promise<T> {
  const client = await connectClient(pool, signal);
  let destroy = false;
  try {
    const pid = await readBackendPid(client);
    if (isAborted(signal)) throw abortError(signal);
    const onAbort = (): void => {
      if (pid !== null) cancelBackend(pool, pid);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await drizzle(client).transaction(
        async (tx) => {
          if (isAborted(signal)) throw abortError(signal);
          const result = await work(client, tx);
          if (isAborted(signal)) throw abortError(signal);
          return result;
        },
        { isolationLevel: "read committed" },
      );
    } catch (error) {
      if (isAborted(signal)) throw abortError(signal);
      throw error;
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  } catch (error) {
    if (isAborted(signal)) destroy = true;
    throw error;
  } finally {
    client.release(destroy);
  }
}

async function applyMigration(
  client: PoolClient,
  tx: unknown,
  id: string,
  checksum: string,
  work: (tx: unknown) => Promise<void>,
): Promise<void> {
  await client.query(MIGRATIONS_DDL);
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [id]);
  const existing = await client.query<{ checksum: string }>("SELECT checksum FROM madarch_migrations WHERE id = $1", [
    id,
  ]);
  const current = existing.rows[0];
  if (current) {
    if (current.checksum !== checksum) throw new Error(`Migration checksum mismatch: ${id}`);
    return;
  }
  await work(tx);
  await client.query("INSERT INTO madarch_migrations (id, checksum) VALUES ($1, $2)", [id, checksum]);
}

export function createStorage(pool: Pool): Storage {
  return {
    transaction<T>(signal: AbortSignal, work: (tx: unknown) => Promise<T>): Promise<T> {
      return runWithClient(pool, signal, (_client, tx) => work(tx));
    },
    migrate(id: string, checksum: string, work: (tx: unknown) => Promise<void>): Promise<void> {
      const controller = new AbortController();
      return runWithClient(pool, controller.signal, (client, tx) => applyMigration(client, tx, id, checksum, work));
    },
  };
}
