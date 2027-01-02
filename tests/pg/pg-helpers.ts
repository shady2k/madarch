import net from "node:net";
import assert from "node:assert/strict";
import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { storage, type Storage } from "../../packages/contracts/storage/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";

export const PG_URL = process.env.MADARCH_TEST_PG_URL ?? "";
if (!PG_URL) throw new Error("MADARCH_TEST_PG_URL is required for PostgreSQL tests");

export const PG_GRANTS = { postgres: { read: [], provide: [storage] } } as const;
export const NO_ABORT = () => new AbortController().signal;

export function gate(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined;
  return { promise: new Promise<void>((res) => (resolve = res)), resolve };
}

export async function withStorage<T>(
  appName: string,
  max: number,
  fn: (svc: Storage) => Promise<T>,
  url = PG_URL,
): Promise<T> {
  const kernel = createKernel({
    plugins: [createPostgres({ connectionString: url, max, applicationName: appName })],
    grants: PG_GRANTS,
  });
  await kernel.start();
  try {
    return await kernel.use(storage, fn);
  } finally {
    await kernel.stop();
  }
}

export async function queryCount(sql: string, params?: readonly (string | number | boolean | null)[]): Promise<number> {
  return withStorage("madarch_pg_obs", 1, async (svc) => {
    const res = await svc.transaction(NO_ABORT(), async (tx) => {
      const cnt = (await tx.query(sql, params)).rows[0]?.cnt;
      return typeof cnt === "number" ? cnt : -1;
    });
    assert.equal(res.outcome, "committed");
    return res.value;
  });
}

function wireCommitPair(
  client: net.Socket,
  upstream: net.Socket,
  state: { mode: "drop" | "delay"; pending: boolean; enabled: boolean },
  onCommitReply?: () => Promise<void> | void,
) {
  client.on("data", (chunk: Buffer) => {
    if (state.enabled && chunk.includes("COMMIT")) state.pending = true;
    upstream.write(chunk);
  });
  upstream.on("data", (chunk: Buffer) => {
    if (state.pending && chunk.includes("COMMIT\0")) {
      state.pending = false;
      state.enabled = false;
      if (state.mode === "drop") {
        client.destroy();
        upstream.end();
        return;
      }
      void Promise.resolve(onCommitReply?.()).then(() => {
        if (!client.destroyed) client.write(chunk);
      });
      return;
    }
    if (!client.destroyed) client.write(chunk);
  });
}

export async function startCommitProxy(
  mode: "drop" | "delay",
  onCommitReply?: () => Promise<void> | void,
  initiallyArmed = true,
) {
  const [target, sockets] = [new URL(PG_URL), new Set<net.Socket>()];
  const [upHost, upPort] = [target.hostname, Number(target.port) || 5432];
  const state = { mode, pending: false, enabled: initiallyArmed };
  const server = net.createServer((client) => {
    const upstream = net.connect(upPort, upHost);
    sockets.add(client);
    sockets.add(upstream);
    wireCommitPair(client, upstream, state, onCommitReply);
    client.on("close", () => upstream.end());
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
  });
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  target.hostname = "127.0.0.1";
  target.port = String(addr.port);
  return {
    url: target.toString(),
    arm: () => {
      state.enabled = true;
    },
    close: async () => {
      for (const sock of sockets) sock.destroy();
      await new Promise<void>((res) => {
        server.close(() => {
          res();
        });
      });
    },
  };
}
