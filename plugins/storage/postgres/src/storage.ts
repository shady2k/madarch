import {
  createEventLog,
  eventAuditMigration,
  eventGroupMigration,
  eventLogSchema,
  eventPurposeMigration,
  eventSnapshotMigration,
  fillProgressIndexes,
  fillReceiptIndex,
} from "./event-log.ts";
import { createOutbox, outboxCoalesceMigration, outboxDeliveredMigration, outboxSchema, runActive } from "./outbox.ts";
import type { Pool, PoolClient } from "pg";
import { MigrationChecksumMismatchError, type Storage } from "@madarch/contract-storage";
import type { EventLogEntry } from "@madarch/contract-event-log";
import { abortError, attachAbort, connectClient, makeTx, type StorageTx } from "./client.ts";
type TxFailureCause = Extract<Awaited<ReturnType<Storage["transaction"]>>, { outcome: "rolled_back" }>["cause"];
type TxResult<T> =
  | { readonly outcome: "committed"; readonly value: T }
  | { readonly outcome: "rolled_back"; readonly cause: TxFailureCause }
  | { readonly outcome: "unknown"; readonly cause: TxFailureCause };
type TxStep<T> = { readonly result: TxResult<T>; readonly destroy: boolean };
const MIGRATIONS_DDL =
  "CREATE TABLE IF NOT EXISTS madarch_migrations (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())";

function isDefinitiveCommitRollback(error: object): boolean {
  const code = "code" in error ? error.code : undefined;
  const severity = "severity" in error ? error.severity : undefined;
  if (typeof code !== "string" || typeof severity !== "string") return false;
  if (!/^[0-9A-Z]{5}$/.test(code)) return false;
  return !code.startsWith("08") && !code.startsWith("57P") && !code.startsWith("58");
}
async function safeRollback(client: PoolClient): Promise<boolean> {
  try {
    const res = await client.query("ROLLBACK");
    return res.command === "ROLLBACK";
  } catch {
    return false;
  }
}
async function commitTx<T>(client: PoolClient, value: T): Promise<TxStep<T>> {
  try {
    const res = await client.query("COMMIT");
    if (res.command === "COMMIT") return { result: { outcome: "committed", value }, destroy: false };
    if (res.command === "ROLLBACK") {
      return {
        result: { outcome: "rolled_back", cause: new Error("Transaction rolled back on COMMIT") },
        destroy: false,
      };
    }
    return {
      result: { outcome: "unknown", cause: new Error(`Unexpected COMMIT command: ${res.command}`) },
      destroy: true,
    };
  } catch (error) {
    if (typeof error === "object" && error !== null && isDefinitiveCommitRollback(error))
      return { result: { outcome: "rolled_back", cause: error }, destroy: false };
    return { result: { outcome: "unknown", cause: error }, destroy: true };
  }
}
async function rollbackResult<T>(
  client: PoolClient,
  cause: TxFailureCause,
  cancelDone: Promise<void> | undefined,
): Promise<TxStep<T>> {
  if (cancelDone) await cancelDone;
  const clean = await safeRollback(client);
  return { result: { outcome: "rolled_back", cause }, destroy: !clean };
}
async function beginTx(
  client: PoolClient,
  signal: AbortSignal | undefined,
): Promise<{ ok: true } | { ok: false; cause: TxFailureCause }> {
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    return { ok: true };
  } catch (error) {
    return { ok: false, cause: signal?.aborted ? abortError(signal) : error };
  }
}

async function runBodyAndCommit<T>(
  client: PoolClient,
  signal: AbortSignal | undefined,
  work: (client: PoolClient, tx: StorageTx) => Promise<T>,
  abort: ReturnType<typeof attachAbort>,
): Promise<TxStep<T>> {
  const { tx, close } = makeTx(client, signal);
  try {
    if (signal?.aborted) throw abortError(signal);
    const value = await work(client, tx);
    close();
    abort.detach();
    if (signal?.aborted) return await rollbackResult(client, abortError(signal), abort.cancelDone());
    return await commitTx(client, value);
  } catch (error) {
    close();
    abort.detach();
    return rollbackResult(client, signal?.aborted ? abortError(signal) : error, abort.cancelDone());
  }
}

async function executeTx<T>(
  client: PoolClient,
  connectionString: string,
  signal: AbortSignal | undefined,
  work: (client: PoolClient, tx: StorageTx) => Promise<T>,
): Promise<TxStep<T>> {
  const abort = attachAbort(client, connectionString, signal);
  const begun = await beginTx(client, signal);
  if (!begun.ok) {
    abort.detach();
    await abort.cancelDone();
    return { result: { outcome: "rolled_back", cause: begun.cause }, destroy: true };
  }
  return runBodyAndCommit(client, signal, work, abort);
}
async function runWithClient<T>(
  pool: Pool,
  connectionString: string,
  signal: AbortSignal | undefined,
  work: (client: PoolClient, tx: StorageTx) => Promise<T>,
): Promise<TxResult<T>> {
  let client: PoolClient;
  try {
    client = signal ? await connectClient(pool, signal) : await pool.connect();
  } catch (error) {
    return { outcome: "rolled_back", cause: error };
  }
  const onClientError = (): void => undefined;
  client.on("error", onClientError);
  let destroy = false;
  try {
    const out = await executeTx(client, connectionString, signal, work);
    destroy = out.destroy;
    return out.result;
  } finally {
    client.off("error", onClientError);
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
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["madarch_migrations"]);
  await client.query(MIGRATIONS_DDL);
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [id]);
  const sql = "SELECT checksum FROM madarch_migrations WHERE id = $1";
  const current = (await client.query<{ checksum: string }>(sql, [id])).rows[0];
  if (current) {
    if (current.checksum !== checksum) throw new MigrationChecksumMismatchError(id);
    return;
  }
  await work(tx);
  await client.query("INSERT INTO madarch_migrations (id, checksum) VALUES ($1, $2)", [id, checksum]);
}
type StorageHooks = {
  readonly onEventAppend?: (handle: symbol, entries: readonly EventLogEntry[]) => Promise<void>;
};
async function migrateEventLog(mig: (id: string, sql: string) => () => Promise<void>) {
  await mig("storage.events.1", eventLogSchema)();
  await mig("storage.events.2", eventAuditMigration)();
  await mig("storage.events.3", fillProgressIndexes)();
  await mig("storage.events.4", eventSnapshotMigration)();
  await mig("storage.events.5", fillReceiptIndex)();
  await mig("storage.events.6", eventPurposeMigration)();
  await mig("storage.events.7", eventGroupMigration)();
}
export function createStorage(pool: Pool, connectionString: string, hooks?: StorageHooks): Storage {
  const activeTransactions = new Map<symbol, StorageTx>();
  const resolve = (handle: symbol): StorageTx => {
    const tx = activeTransactions.get(handle);
    if (!tx) throw new Error("Staging requires a live transaction from this storage service");
    return tx;
  };
  const txRun: Storage["transaction"] = (signal, work) =>
    runWithClient(pool, connectionString, signal, async (_client, tx) => runActive(activeTransactions, tx, work));
  const mig = (id: string, ddl: string) => () => service.migrate(id, id, async (tx) => void (await tx.query(ddl)));
  const service: Storage = {
    outbox: createOutbox(pool, resolve, async () => {
      await mig("storage.outbox.1", outboxSchema)();
      await mig("storage.outbox.2", outboxDeliveredMigration)();
      await mig("storage.outbox.3", outboxCoalesceMigration)();
    }),
    eventLog: createEventLog({ transaction: txRun }, resolve, () => migrateEventLog(mig), hooks?.onEventAppend),
    transaction: txRun,
    async migrate(id: string, checksum: string, work: (tx: StorageTx) => Promise<void>): Promise<void> {
      const res = await runWithClient(pool, connectionString, undefined, (client, tx) =>
        applyMigration(client, tx, id, checksum, work),
      );
      if (res.outcome === "committed") return;
      throw res.cause instanceof Error ? res.cause : new Error(String(res.cause));
    },
  };
  return service;
}
