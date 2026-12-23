import { eventLog } from "@madarch/contract-event-log";
import { Pool } from "pg";
import { storage } from "@madarch/contract-storage";
import type { Plugin, PluginContext } from "@madarch/plugin-api";
import { createStorage } from "./storage.ts";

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

export function createPostgres(config: PostgresConfig): Plugin {
  return {
    manifest: {
      id: "postgres",
      requires: [],
      provides: [storage.name, ...(config.eventLog ? [eventLog.name] : [])],
    },
    async setup(ctx: PluginContext): Promise<void> {
      const pool = createPool(config);
      let closed = false;
      const closePool = async (): Promise<void> => {
        if (closed) return;
        closed = true;
        await pool.end();
      };
      ctx.effect(() => closePool);
      const svc = createStorage(pool, config.connectionString);
      try {
        await pool.query("SELECT 1");
        const log = svc.eventLog;
        await log?.initialize();
        if (config.eventLog) {
          if (!log) throw new Error("Storage event log unavailable");
          ctx.provide(eventLog, { append: (entries, signal) => log.append(undefined, entries, signal) });
        }
      } catch (error) {
        await closePool();
        throw error;
      }
      ctx.provide(storage, svc);
    },
  };
}
