import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startBrowserServer, type CdpPage } from "../ui-browser-cdp.test.ts";
import { startInProcessRunServer, type InProcessRunServer } from "./automation-run-details-lifecycle-server.ts";
import { NO_ABORT, PG_URL, withStorage } from "./pg-helpers.ts";

type SseEntry = { readonly event: string; readonly topic?: string; readonly payload?: unknown };

function parseSseBlock(block: string): SseEntry | undefined {
  let event = "message";
  const dataLines: string[] = [];
  for (const line of block.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
  }
  if (!dataLines.length) return undefined;
  if (event !== "domain-event") return { event };
  const parsed = JSON.parse(dataLines.join("\n")) as { topic?: string; payload?: unknown };
  return {
    event,
    ...(parsed.topic ? { topic: parsed.topic } : {}),
    ...(parsed.payload !== undefined ? { payload: parsed.payload } : {}),
  };
}

async function readSseStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
  sink: SseEntry[],
): Promise<void> {
  const decoder = new TextDecoder();
  let buf = "";
  while (!signal.aborted) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const blocks = buf.split("\n\n");
    buf = blocks.pop() ?? "";
    for (const block of blocks) {
      const entry = parseSseBlock(block);
      if (entry) sink.push(entry);
    }
  }
}

async function startSseTap(baseUrl: string, signal: AbortSignal, sink: SseEntry[]): Promise<void> {
  const login = await fetch(`${baseUrl}/api/auth/local`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: baseUrl },
    body: "{}",
  });
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  const res = await fetch(`${baseUrl}/api/ui/events?host=2`, {
    headers: { cookie, accept: "text/event-stream" },
    signal,
  });
  const reader = res.body?.getReader();
  if (reader) await readSseStream(reader, signal, sink);
}

async function signInRussian(page: CdpPage, url: string): Promise<void> {
  await page.setViewport(1440, 900);
  await page.navigate(url);
  await page.waitFor("document.readyState === 'complete' && location.protocol === 'http:'");
  await page.evalJs("localStorage.setItem('madarch.language', 'ru')");
  await page.navigate(`${url}/?lang=ru`);
  await page.waitFor(
    `[...document.querySelectorAll('button')].some(b => /Войти|Sign in/i.test(b.textContent || '')) || Boolean(document.body?.innerText?.includes("Главная"))`,
    15_000,
  );
  const needsLogin = await page.evalJs<boolean>(
    `[...document.querySelectorAll('button')].some(b => /Войти|Sign in/i.test(b.textContent || ''))`,
  );
  if (needsLogin) {
    await page.evalJs(
      `[...document.querySelectorAll('button')].find(b => /Войти|Sign in/i.test(b.textContent || '')).click()`,
    );
    await page.waitFor(
      `![...document.querySelectorAll('button')].some(b => /Войти|Sign in/i.test(b.textContent || ''))`,
      10_000,
    );
  }
  await page.waitFor('Boolean(document.body?.innerText?.includes("Автоматизации"))', 15_000);
}

const hasRunTopic = (events: readonly SseEntry[], runId: string, topics: readonly string[]) =>
  events.some(
    (entry) =>
      entry.topic !== undefined &&
      topics.includes(entry.topic) &&
      (entry.payload as { runId?: unknown } | undefined)?.runId === runId,
  );

const BADGE_SELECTOR = '[data-testid="record-inspector"] .ui-badge';

async function countRunGetRequests(page: CdpPage): Promise<number> {
  return page.evalJs<number>(
    `performance.getEntriesByType("resource").filter(e => e.name.includes("automation.run.get")).length`,
  );
}

async function readStatusBadge(page: CdpPage): Promise<string> {
  return page.evalJs<string>(`document.querySelector(${JSON.stringify(BADGE_SELECTOR)})?.textContent?.trim() ?? ""`);
}

async function seedQueuedRun(rule: {
  readonly workspaceId: string;
  readonly ruleId: string;
  readonly revision: string;
  readonly principalId: string;
}): Promise<string> {
  const runId = `sse-run-${crypto.randomUUID()}`;
  const startedAt = new Date().toISOString();
  const record = {
    workspaceId: rule.workspaceId,
    runId,
    ruleId: rule.ruleId,
    ruleRevision: rule.revision,
    principalId: rule.principalId,
    status: "queued",
    startedAt,
    trigger: { kind: "manual" },
  };
  await withStorage("madarch_sse_test_seed", 1, async (svc) => {
    const res = await svc.transaction(NO_ABORT(), async (tx) => {
      await tx.query(
        "INSERT INTO automation_runs (workspace_id, run_id, started_at, record) VALUES ($1, $2, $3, $4::jsonb)",
        [rule.workspaceId, runId, startedAt, JSON.stringify(record)],
      );
    });
    assert.equal(res.outcome, "committed");
  });
  return runId;
}

async function waitForCancelledStatus(
  page: CdpPage,
  sseEvents: SseEntry[],
  runId: string,
  token: string,
  beforeRunGetCount: number,
): Promise<void> {
  const until = Date.now() + 15_000;
  while (Date.now() < until) {
    if (hasRunTopic(sseEvents, runId, ["automation.run.cancelled"])) break;
    await Bun.sleep(100);
  }
  await page.waitFor(
    `document.querySelector(${JSON.stringify(BADGE_SELECTOR)})?.textContent?.trim() === "Отменено"`,
    10_000,
  );
  assert.equal(hasRunTopic(sseEvents, runId, ["automation.run.cancelled"]), true);
  assert.equal(await readStatusBadge(page), "Отменено");
  assert.equal(await page.evalJs<string>("window.__noReloadToken"), token);
  const afterRunGetCount = await countRunGetRequests(page);
  assert.ok(
    afterRunGetCount > beforeRunGetCount,
    `expected new automation.run.get (${String(beforeRunGetCount)} -> ${String(afterRunGetCount)})`,
  );
}

async function verifyRunDetailsLive(
  server: Awaited<ReturnType<typeof startBrowserServer>>,
  page: CdpPage,
  sseEvents: SseEntry[],
): Promise<void> {
  const rules = (await server.invoke("automation.rule.list", {})) as {
    items: readonly { workspaceId: string; ruleId: string; revision: string; principalId: string }[];
  };
  const rule = rules.items.find((item) => item.ruleId === "fill-from-sources");
  assert.ok(rule);
  const runId = await seedQueuedRun(rule);
  const initial = (await server.invoke("automation.run.get", { id: runId })) as { run?: { status?: string } };
  assert.equal(initial.run?.status, "queued");

  await page.navigate(`${server.url}/?sse-check=1#automations/fill-from-sources/runs/${runId}`);
  await page.waitFor(
    `Boolean(document.body?.innerText?.includes(${JSON.stringify(runId)})) && document.querySelector(${JSON.stringify(BADGE_SELECTOR)})?.textContent?.trim() === "В очереди"`,
    15_000,
  );
  assert.equal(await readStatusBadge(page), "В очереди");
  const beforeRunGetCount = await countRunGetRequests(page);
  assert.ok(beforeRunGetCount >= 1);
  const token = `tok-${String(Date.now())}`;
  await page.evalJs(`window.__noReloadToken = ${JSON.stringify(token)}`);

  const cancelled = await server.invoke("automation.run.cancel", { id: runId });
  assert.equal(Boolean(cancelled), true);
  await waitForCancelledStatus(page, sseEvents, runId, token, beforeRunGetCount);
}

async function waitForSseTopic(sseEvents: SseEntry[], runId: string, topic: string): Promise<void> {
  const until = Date.now() + 15_000;
  while (Date.now() < until) {
    if (hasRunTopic(sseEvents, runId, [topic])) return;
    await Bun.sleep(100);
  }
  assert.fail(`timed out waiting for SSE topic ${topic} for run ${runId}`);
}

async function waitForLifecycleStep(
  page: CdpPage,
  sseEvents: SseEntry[],
  runId: string,
  topic: string,
  token: string,
  previousCount: number,
  checkJs: string,
): Promise<number> {
  await waitForSseTopic(sseEvents, runId, topic);
  await page.waitFor(checkJs, 10_000);
  assert.equal(hasRunTopic(sseEvents, runId, [topic]), true);
  assert.equal(await page.evalJs<string>("window.__noReloadToken"), token);
  const nextCount = await countRunGetRequests(page);
  assert.ok(
    nextCount > previousCount,
    `expected new automation.run.get after ${topic} (${String(previousCount)} -> ${String(nextCount)})`,
  );
  return nextCount;
}

async function openQueuedLifecycleRun(
  server: InProcessRunServer,
  page: CdpPage,
  rule: { workspaceId: string; ruleId: string; revision: string; principalId: string },
  runId: string,
): Promise<{ token: string; runGetCount: number; startedAt: string }> {
  const startedAt = new Date().toISOString();
  await server.withStore((store) =>
    store.queueRun(
      {
        workspaceId: rule.workspaceId,
        runId,
        ruleId: rule.ruleId,
        ruleRevision: rule.revision,
        name: rule.ruleId,
        principalId: rule.principalId,
        status: "queued",
        startedAt,
        trigger: { kind: "manual" },
      },
      () => Promise.resolve(),
      NO_ABORT(),
    ),
  );
  await page.navigate(`${server.url}/?sse-lifecycle=1#automations/fill-from-sources/runs/${runId}`);
  await page.waitFor(
    `Boolean(document.body?.innerText?.includes(${JSON.stringify(runId)})) && document.querySelector(${JSON.stringify(BADGE_SELECTOR)})?.textContent?.trim() === "В очереди"`,
    15_000,
  );
  assert.equal(await readStatusBadge(page), "В очереди");
  const token = `tok-ok-${String(Date.now())}`;
  await page.evalJs(`window.__noReloadToken = ${JSON.stringify(token)}`);
  const runGetCount = await countRunGetRequests(page);
  assert.ok(runGetCount >= 1);
  return { token, runGetCount, startedAt };
}

async function assertStartedStep(
  server: InProcessRunServer,
  page: CdpPage,
  sseEvents: SseEntry[],
  ctx: { workspaceId: string; runId: string; token: string; count: number },
): Promise<number> {
  await server.withStore((store) => store.claimRun(ctx.workspaceId, ctx.runId, NO_ABORT()));
  const next = await waitForLifecycleStep(
    page,
    sseEvents,
    ctx.runId,
    "automation.run.started",
    ctx.token,
    ctx.count,
    `document.querySelector(${JSON.stringify(BADGE_SELECTOR)})?.textContent?.trim() === "Выполняется"`,
  );
  assert.equal(await readStatusBadge(page), "Выполняется");
  return next;
}

async function assertProgressStep(
  server: InProcessRunServer,
  page: CdpPage,
  sseEvents: SseEntry[],
  ctx: { workspaceId: string; runId: string; token: string; count: number },
): Promise<number> {
  await server.withStore((store) =>
    store.appendProgress(
      ctx.workspaceId,
      ctx.runId,
      { sequence: 0, at: new Date().toISOString(), kind: "progress", value: { phase: "executing" } },
      NO_ABORT(),
    ),
  );
  return waitForLifecycleStep(
    page,
    sseEvents,
    ctx.runId,
    "automation.run.progress",
    ctx.token,
    ctx.count,
    `Boolean(document.body?.innerText?.includes("Выполнение"))`,
  );
}

async function assertFinishedStep(
  server: InProcessRunServer,
  page: CdpPage,
  sseEvents: SseEntry[],
  ctx: {
    rule: { workspaceId: string; ruleId: string; revision: string; principalId: string };
    runId: string;
    startedAt: string;
    token: string;
    count: number;
  },
): Promise<void> {
  await server.withStore((store) =>
    store.finishRun(
      {
        workspaceId: ctx.rule.workspaceId,
        runId: ctx.runId,
        ruleId: ctx.rule.ruleId,
        ruleRevision: ctx.rule.revision,
        name: ctx.rule.ruleId,
        principalId: ctx.rule.principalId,
        status: "completed",
        startedAt: ctx.startedAt,
        finishedAt: new Date().toISOString(),
        trigger: { kind: "manual" },
      },
      NO_ABORT(),
    ),
  );
  await waitForLifecycleStep(
    page,
    sseEvents,
    ctx.runId,
    "automation.run.finished",
    ctx.token,
    ctx.count,
    `document.querySelector(${JSON.stringify(BADGE_SELECTOR)})?.textContent?.trim() === "Выполнено"`,
  );
  assert.equal(await readStatusBadge(page), "Выполнено");
}

async function advanceLifecycleSteps(
  server: InProcessRunServer,
  page: CdpPage,
  sseEvents: SseEntry[],
  rule: { workspaceId: string; ruleId: string; revision: string; principalId: string },
  runId: string,
  startedAt: string,
  token: string,
  initialCount: number,
): Promise<void> {
  const { workspaceId } = rule;
  const startedCount = await assertStartedStep(server, page, sseEvents, {
    workspaceId,
    runId,
    token,
    count: initialCount,
  });
  const progressCount = await assertProgressStep(server, page, sseEvents, {
    workspaceId,
    runId,
    token,
    count: startedCount,
  });
  await assertFinishedStep(server, page, sseEvents, { rule, runId, startedAt, token, count: progressCount });
}

async function verifySuccessfulLifecycleLive(
  server: InProcessRunServer,
  page: CdpPage,
  sseEvents: SseEntry[],
): Promise<void> {
  const rules = (await server.invoke("automation.rule.list", {})) as {
    items: readonly { workspaceId: string; ruleId: string; revision: string; principalId: string }[];
  };
  const rule = rules.items.find((item) => item.ruleId === "fill-from-sources");
  assert.ok(rule);
  const runId = `sse-ok-${crypto.randomUUID()}`;
  const { token, runGetCount, startedAt } = await openQueuedLifecycleRun(server, page, rule, runId);
  await advanceLifecycleSteps(server, page, sseEvents, rule, runId, startedAt, token, runGetCount);
}

void test(
  "Run Details re-reads and updates over real HTTP /api/ui/events SSE without page reload",
  { timeout: 90_000 },
  async () => {
    const server = await startBrowserServer(PG_URL);
    const sseAbort = new AbortController();
    const sseEvents: SseEntry[] = [];
    let sseTask: Promise<void> | undefined;
    let page: CdpPage | undefined;
    try {
      await server.invoke("workspace.create", {
        name: "SSE Run Details",
        id: `sse-details-${crypto.randomUUID()}`,
        template: "product-management",
      });
      await server.invoke("automation.rule.ensure-defaults", {});
      sseTask = startSseTap(server.url, sseAbort.signal, sseEvents).catch(() => undefined);
      page = await launchCdpPage();
      await signInRussian(page, server.url);
      await verifyRunDetailsLive(server, page, sseEvents);
    } finally {
      sseAbort.abort();
      await sseTask;
      await page?.close();
      await server.stop();
    }
  },
);

void test(
  "Run Details updates through started, progress, and completed over real HTTP /api/ui/events SSE without page reload",
  { timeout: 90_000 },
  async () => {
    const server = await startInProcessRunServer(PG_URL);
    const sseAbort = new AbortController();
    const sseEvents: SseEntry[] = [];
    let sseTask: Promise<void> | undefined;
    let page: CdpPage | undefined;
    try {
      await server.invoke("workspace.create", {
        name: "SSE Run Lifecycle",
        id: `sse-lifecycle-${crypto.randomUUID()}`,
        template: "product-management",
      });
      await server.invoke("automation.rule.ensure-defaults", {});
      sseTask = startSseTap(server.url, sseAbort.signal, sseEvents).catch(() => undefined);
      page = await launchCdpPage();
      await signInRussian(page, server.url);
      await verifySuccessfulLifecycleLive(server, page, sseEvents);
    } finally {
      sseAbort.abort();
      await sseTask;
      await page?.close();
      await server.stop();
    }
  },
);

void test(
  "startInProcessRunServer cleans up server, env, and home dir when login fails",
  { timeout: 30_000 },
  async () => {
    const savedEnv = {
      MADARCH_PG_URL: process.env.MADARCH_PG_URL,
      MADARCH_WEB_PORT: process.env.MADARCH_WEB_PORT,
      MADARCH_HOME: process.env.MADARCH_HOME,
    };
    let capturedUrl = "";
    let capturedHome = "";
    await assert.rejects(
      () =>
        startInProcessRunServer(PG_URL, {
          createInvoker: (url) => {
            capturedUrl = url;
            capturedHome = process.env.MADARCH_HOME ?? "";
            return Promise.reject(new Error("owner login failed: 500"));
          },
        }),
      /owner login failed: 500/,
    );
    assert.equal(process.env.MADARCH_PG_URL, savedEnv.MADARCH_PG_URL);
    assert.equal(process.env.MADARCH_WEB_PORT, savedEnv.MADARCH_WEB_PORT);
    assert.equal(process.env.MADARCH_HOME, savedEnv.MADARCH_HOME);
    assert.ok(capturedUrl.length > 0 && capturedHome.length > 0);
    const { existsSync } = await import("node:fs");
    assert.equal(existsSync(capturedHome), false);
    await assert.rejects(() => fetch(`${capturedUrl}/health`));
  },
);

void test(
  "startInProcessRunServer cleans up server, env, and home dir when init fails after kernel start",
  { timeout: 30_000 },
  async () => {
    const savedEnv = {
      MADARCH_PG_URL: process.env.MADARCH_PG_URL,
      MADARCH_WEB_PORT: process.env.MADARCH_WEB_PORT,
      MADARCH_HOME: process.env.MADARCH_HOME,
    };
    let capturedUrl = "";
    let capturedHome = "";
    await assert.rejects(
      () =>
        startInProcessRunServer(PG_URL, {
          afterStart: () => {
            capturedUrl = `http://127.0.0.1:${process.env.MADARCH_WEB_PORT ?? ""}`;
            capturedHome = process.env.MADARCH_HOME ?? "";
            return Promise.reject(new Error("catalog init failed"));
          },
        }),
      /catalog init failed/,
    );
    assert.equal(process.env.MADARCH_PG_URL, savedEnv.MADARCH_PG_URL);
    assert.equal(process.env.MADARCH_WEB_PORT, savedEnv.MADARCH_WEB_PORT);
    assert.equal(process.env.MADARCH_HOME, savedEnv.MADARCH_HOME);
    assert.ok(capturedUrl.length > 0 && capturedHome.length > 0);
    const { existsSync } = await import("node:fs");
    assert.equal(existsSync(capturedHome), false);
    await assert.rejects(() => fetch(`${capturedUrl}/health`));
  },
);
