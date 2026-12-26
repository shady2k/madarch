import { eventLog, type EventLogEntry, type EventLogListener } from "@madarch/contract-event-log";
import { Pool } from "pg";
import { storage } from "@madarch/contract-storage";
import { contractReference, type Plugin, type PluginContext } from "@madarch/plugin-api";
import { createStorage } from "./storage.ts";

// Host grant metadata carries no storage service methods.
export const storageGrant = Object.freeze(contractReference(storage));

interface PostgresConfig {
  readonly connectionString: string;
  readonly eventLog?: boolean;
  readonly max?: number;
  readonly idleTimeoutMillis?: number;
  readonly connectionTimeoutMillis?: number;
  readonly applicationName?: string;
}

function createPool(config: PostgresConfig): Pool {
  const pool = new Pool({
    connectionString: config.connectionString,
    ...(config.max !== undefined ? { max: config.max } : {}),
    ...(config.idleTimeoutMillis !== undefined ? { idleTimeoutMillis: config.idleTimeoutMillis } : {}),
    ...(config.connectionTimeoutMillis !== undefined
      ? { connectionTimeoutMillis: config.connectionTimeoutMillis }
      : {}),
    ...(config.applicationName !== undefined ? { application_name: config.applicationName } : {}),
  });
  pool.on("error", () => undefined);
  return pool;
}

function eventLogHub() {
  const listeners = new Set<EventLogListener>();
  const hooks = {
    onEventAppend: async (handle: symbol, entries: readonly EventLogEntry[]): Promise<void> => {
      for (const listener of [...listeners]) await listener(entries, handle);
    },
  };
  const subscribe = (listener: EventLogListener): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  return { hooks, subscribe };
}

function postgresManifest(eventLogEnabled: boolean): Plugin["manifest"] {
  return eventLogEnabled
    ? { version: "0.1.0", id: "postgres", requires: [], provides: [storage, eventLog] }
    : { version: "0.1.0", id: "postgres", requires: [], provides: [storage] };
}
export function createPostgres(config: PostgresConfig): Plugin {
  return {
    manifest: postgresManifest(Boolean(config.eventLog)),
    async setup(ctx: PluginContext): Promise<void> {
      const pool = createPool(config);
      let closed = false;
      const closePool = async (): Promise<void> => {
        if (closed) return;
        closed = true;
        await pool.end();
      };
      ctx.effect(() => closePool);
      const hub = eventLogHub();
      const svc = createStorage(pool, config.connectionString, config.eventLog ? hub.hooks : undefined);
      try {
        await pool.query("SELECT 1");
        const log = svc.eventLog;
        await log?.initialize();
        if (config.eventLog) {
          if (!log) throw new Error("Storage event log unavailable");
          ctx.provide(eventLog, {
            append: (entries, signal) => log.append(undefined, entries, signal),
            subscribe: hub.subscribe,
          });
        }
      } catch (error) {
        await closePool();
        throw error;
      }
      ctx.provide(storage, svc);
    },
  };
}
