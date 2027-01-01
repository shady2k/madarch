import type { GraphRow } from "../../packages/contracts/graph/src/index.ts";
import { browserWorkspaceOps } from "../../test-support/browser-workspace-operations.ts";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PG_URL } from "./pg-helpers.ts";
import { runSidebarScrollMatrix, SIDEBAR_EXTRA_PLUGINS } from "../ui-sidebar-scroll-browser.test.ts";

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = net.createServer().on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => {
        resolve(typeof addr === "object" && addr ? addr.port : 0);
      });
    });
  });

async function waitForHealth(url: string, deadline: number): Promise<void> {
  while (Date.now() < deadline) {
    const res = await fetch(`${url}/health`).catch(() => undefined);
    if (res?.ok && ((await res.json()) as { ready?: boolean }).ready) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for PostgreSQL web server at ${url}`);
}

function stopServer(proc: ChildProcess, homeDir: string): Promise<void> {
  proc.kill("SIGTERM");
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      fs.rmSync(homeDir, { recursive: true, force: true });
      resolve();
    };
    proc.once("exit", finish);
    setTimeout(finish, 2000);
  });
}

async function startPostgresWebServer() {
  const port = await freePort();
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ui-pg-browser-"));
  const url = `http://127.0.0.1:${String(port)}`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MADARCH_PG_URL: PG_URL,
    MADARCH_WEB_HOST: "127.0.0.1",
    MADARCH_WEB_PORT: String(port),
    MADARCH_NO_OPEN: "1",
    MADARCH_HOME: homeDir,
  };
  delete env.MADARCH_GRAPH;
  delete env.MADARCH_HOST_ACCESS;
  const proc = spawn(process.execPath, ["apps/madarch/src/main.ts", "serve", "--no-open"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    await waitForHealth(url, Date.now() + 25_000);
  } catch (err) {
    await stopServer(proc, homeDir);
    throw err;
  }
  return {
    url,
    async invoke(operation: string, input: GraphRow): Promise<void> {
      const res = await fetch(`${url}/api/operations/invoke?name=${encodeURIComponent(operation)}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-madarch-request": "invoke" },
        body: JSON.stringify(input),
      });
      if (!res.ok) throw new Error(`invoke ${operation} failed: ${String(res.status)}`);
    },
    stop: () => stopServer(proc, homeDir),
  };
}

void test(
  "postgres browser regression: all 7 pinned sidebar links (incl. #tracker and #automations) stay fixed while middle scrolls",
  { timeout: 60_000 },
  async () => {
    const server = await startPostgresWebServer();
    try {
      await server.invoke(browserWorkspaceOps.create.name, {
        id: `sidebar-scroll-pg-${String(Date.now())}`,
        name: "Menu Scroll PG",
        template: "product-management",
        plugins: [...SIDEBAR_EXTRA_PLUGINS],
        language: "ru",
      });
      await runSidebarScrollMatrix(
        server.url,
        ["#", "#catalog", "#glossary", "#tracker", "#automations", "#events", "#settings"],
        "postgres",
      );
    } finally {
      await server.stop();
    }
  },
);
