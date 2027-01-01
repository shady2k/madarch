import { Client } from "pg";
import type { Pool, PoolClient } from "pg";
import type { Storage } from "@madarch/contract-storage";

export type StorageTx = Parameters<Parameters<Storage["transaction"]>[1]>[0];
export type SqlRow = Awaited<ReturnType<StorageTx["query"]>>["rows"][number];

export function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("Transaction aborted");
}

function backendPid(client: PoolClient): number | null {
  const raw = "processID" in client ? client.processID : undefined;
  return typeof raw === "number" ? raw : null;
}

export function connectClient(pool: Pool, signal: AbortSignal): Promise<PoolClient> {
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<PoolClient>((resolve, reject) => {
    const onAbort = (): void => {
      reject(abortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    pool.connect().then(
      (client) => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) {
          client.release();
          return;
        }
        resolve(client);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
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
    // Best-effort cancellation; caller observes abort outcome.
  } finally {
    await cancelClient.end().catch(() => undefined);
  }
}

export function makeTx(client: PoolClient, signal: AbortSignal | undefined): { tx: StorageTx; close: () => void } {
  let open = true;
  const query: StorageTx["query"] = async (statement, params) => {
    if (!open) throw new Error("Transaction is closed");
    if (signal?.aborted) throw abortError(signal);
    const res = await client.query<SqlRow>(statement, params && [...params]);
    return { rows: res.rows };
  };
  return {
    tx: Object.freeze({ query }),
    close: () => {
      open = false;
    },
  };
}

export function attachAbort(client: PoolClient, connectionString: string, signal: AbortSignal | undefined) {
  let cancelDone: Promise<void> | undefined;
  const pid = backendPid(client);
  const onAbort = (): void => {
    if (pid !== null) cancelDone = cancelBackend(connectionString, pid);
  };
  if (signal) signal.addEventListener("abort", onAbort, { once: true });
  return {
    detach: () => signal?.removeEventListener("abort", onAbort),
    cancelDone: () => cancelDone,
  };
}
