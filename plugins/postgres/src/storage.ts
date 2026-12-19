import { drizzle } from "drizzle-orm/node-postgres";
import { Client } from "pg";
import type { Pool, PoolClient } from "pg";
import type { Storage } from "@madarch/contract-storage";

type StorageTx = Parameters<Parameters<Storage["transaction"]>[1]>[0];

const MIGRATIONS_DDL =
  "CREATE TABLE IF NOT EXISTS madarch_migrations (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())";

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("Transaction aborted");
}

function backendPid(client: PoolClient): number | null {
  const raw = (client as { processID?: unknown }).processID;
  return typeof raw === "number" ? raw : null;
}

function connectClient(pool: Pool, signal: AbortSignal): Promise<PoolClient> {
  if (signal.aborted) return Promise.reject(abortError(signal));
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

async function cancelBackend(connectionString: string, pid: number): Promise<void> {
  const cancelClient = new Client({ connectionString });
  cancelClient.on("error", () => undefined);
  try {
    await cancelClient.connect();
    await cancelClient.query("SELECT pg_cancel_backend($1)", [pid]);
  } catch {
    // Best-effort cancellation; caller observes abort error.
  } finally {
    await cancelClient.end().catch(() => undefined);
  }
}

function makeTx(client: PoolClient, signal: AbortSignal | undefined): { tx: StorageTx; close: () => void } {
  let open = true;
  const query: StorageTx["query"] = async (statement, params) => {
    if (!open) throw new Error("Transaction is closed");
    if (signal?.aborted) throw abortError(signal);
    const res = params
      ? await client.query<Record<string, unknown>>(statement, [...params])
      : await client.query<Record<string, unknown>>(statement);
    return { rows: res.rows };
  };
  return {
    tx: Object.freeze({ query }),
    close: () => {
      open = false;
    },
  };
}

async function executeTx<T>(
  client: PoolClient,
  connectionString: string,
  signal: AbortSignal | undefined,
  work: (client: PoolClient, tx: StorageTx) => Promise<T>,
): Promise<T> {
  let committing = false;
  let cancelDone: Promise<void> | undefined;
  const pid = backendPid(client);
  const onAbort = (): void => {
    if (committing || pid === null) return;
    cancelDone = cancelBackend(connectionString, pid);
  };
  if (signal) signal.addEventListener("abort", onAbort, { once: true });
  const { tx, close } = makeTx(client, signal);
  const runBody = async (): Promise<T> => {
    if (signal?.aborted) throw abortError(signal);
    try {
      const result = await work(client, tx);
      if (signal?.aborted) throw abortError(signal);
      committing = true;
      signal?.removeEventListener("abort", onAbort);
      return result;
    } finally {
      close();
    }
  };
  try {
    return await drizzle(client).transaction(runBody, { isolationLevel: "read committed" });
  } catch (error) {
    if (signal?.aborted) throw abortError(signal);
    throw error;
  } finally {
    close();
    signal?.removeEventListener("abort", onAbort);
    if (cancelDone) await cancelDone;
  }
}

async function runWithClient<T>(
  pool: Pool,
  connectionString: string,
  signal: AbortSignal | undefined,
  work: (client: PoolClient, tx: StorageTx) => Promise<T>,
): Promise<T> {
  const client = signal ? await connectClient(pool, signal) : await pool.connect();
  let destroy = false;
  try {
    return await executeTx(client, connectionString, signal, work);
  } catch (error) {
    if (signal?.aborted) destroy = true;
    throw error;
  } finally {
    client.release(destroy);
  }
}

async function applyMigration(
  client: PoolClient,
  tx: StorageTx,
  id: string,
  checksum: string,
  work: (tx: StorageTx) => Promise<void>,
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

export function createStorage(pool: Pool, connectionString: string): Storage {
  return {
    transaction<T>(signal: AbortSignal, work: (tx: StorageTx) => Promise<T>): Promise<T> {
      return runWithClient(pool, connectionString, signal, (_client, tx) => work(tx));
    },
    migrate(id: string, checksum: string, work: (tx: StorageTx) => Promise<void>): Promise<void> {
      return runWithClient(pool, connectionString, undefined, (client, tx) =>
        applyMigration(client, tx, id, checksum, work),
      );
    },
  };
}
