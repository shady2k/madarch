import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";

const makeTempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

async function waitForUrl(proc: ReturnType<typeof spawn>, url: string): Promise<string> {
  let out = "";
  proc.stdout?.setEncoding("utf8");
  proc.stdout?.on("data", (chunk: string) => {
    out += chunk;
  });
  for (let i = 0; i < 40 && !out.includes(url); i++) await new Promise((r) => setTimeout(r, 100));
  return out;
}

async function verifyOnboardingFlow(url: string): Promise<void> {
  const opsBefore = (await (await fetch(`${url}/api/operations`)).json()) as string[];
  assert.ok(opsBefore.includes("workspace.create") && opsBefore.includes("marketplace.list"));
  assert.ok(!opsBefore.includes("workspace.update-plugins"));
  const ui = (await (await fetch(`${url}/api/ui`)).json()) as {
    slot: string;
    url: string;
    pageId?: string;
    componentId?: string;
  }[];
  const onboardingPage = ui.find((item) => item.slot === "page.v1" && item.pageId === "onboarding");
  const onboardingComp = ui.find((item) => item.slot === "component.v1" && item.componentId === "view.onboarding");
  assert.ok(onboardingPage && (await fetch(`${url}${onboardingPage.url}`)).status === 200);
  assert.ok(onboardingComp && (await fetch(`${url}${onboardingComp.url}`)).status === 200);
  const res = await fetch(`${url}/api/operations/invoke?name=workspace.create`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-madarch-request": "invoke" },
    body: JSON.stringify({ name: "First Run" }),
  });
  assert.equal(res.status, 200);
  assert.ok(((await (await fetch(`${url}/api/operations`)).json()) as string[]).includes("workspace.update-plugins"));
}

void test("apps/madarch declares bin.madarch, starts local server without serve, and exposes onboarding page.v1", async () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve("apps/madarch/package.json"), "utf8")) as {
    bin?: Record<string, string>;
  };
  assert.equal(pkg.bin?.madarch, "./src/main.ts");
  assert.equal(
    spawnSync(process.execPath, ["apps/madarch/src/main.ts", "serve", "--help"], { encoding: "utf8" }).status,
    0,
  );
  const dir = makeTempDir("madarch-srv-");
  const port = 17931;
  const url = `http://127.0.0.1:${String(port)}`;
  const env: NodeJS.ProcessEnv = { ...process.env, MADARCH_HOME: dir, MADARCH_WEB_PORT: String(port) };
  delete env.MADARCH_HOST_ACCESS;
  delete env.MADARCH_PG_URL;
  const child = spawn(process.execPath, ["apps/madarch/src/main.ts", "--no-open"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    assert.ok((await waitForUrl(child, url)).includes(url));
    await verifyOnboardingFlow(url);
  } finally {
    child.kill("SIGTERM");
    await new Promise((r) => child.once("exit", r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
