import { Pool } from "pg";
import { storage } from "@madarch/contract-storage";
import type { Plugin, PluginContext } from "@madarch/plugin-api";
import { createStorage } from "./storage.ts";

interface PostgresConfig {
  readonly connectionString: string;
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

async function verifyPool(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("SELECT 1");
  } finally {
    client.release();
  }
}

export function createPostgres(config: PostgresConfig): Plugin {
  return {
    manifest: {
      id: "postgres",
      requires: [],
      provides: [storage.name],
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
        await verifyPool(pool);
        await svc.eventLog?.initialize();
      } catch (error) {
        await closePool();
        throw error;
      }
      ctx.provide(storage, svc);
    },
  };
}
