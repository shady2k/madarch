import { Client } from "pg";
import type { Pool, PoolClient } from "pg";
import type { Storage } from "@madarch/contract-storage";

export type StorageTx = Parameters<Parameters<Storage["transaction"]>[1]>[0];

export function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("Transaction aborted");
}

export function backendPid(client: PoolClient): number | null {
  const raw = (client as { processID?: unknown }).processID;
  return typeof raw === "number" ? raw : null;
}

export function connectClient(pool: Pool, signal: AbortSignal): Promise<PoolClient> {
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

export async function cancelBackend(connectionString: string, pid: number): Promise<void> {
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
