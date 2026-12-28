import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startBrowserServer, type CdpPage } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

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

async function countRunGetRequests(page: CdpPage): Promise<number> {
  return page.evalJs<number>(
    `performance.getEntriesByType("resource").filter(e => e.name.includes("automation.run.get")).length`,
  );
}

async function verifyRunDetailsLive(
  server: Awaited<ReturnType<typeof startBrowserServer>>,
  page: CdpPage,
  sseEvents: SseEntry[],
): Promise<void> {
  const rules = (await server.invoke("automation.rule.list", {})) as {
    items: readonly { ruleId: string; revision: string }[];
  };
  const rule = rules.items.find((item) => item.ruleId === "fill-from-sources");
  assert.ok(rule);
  const started = (await server.invoke("automation.run.start", {
    id: rule.ruleId,
    revision: rule.revision,
    input: { source: {} },
  })) as { runId?: string; id?: string; value?: { runId?: string } };
  const runId = started.runId ?? started.id ?? started.value?.runId;
  assert.ok(runId);

  await page.navigate(`${server.url}/?sse-check=1#automations/fill-from-sources/runs/${runId}`);
  await page.waitFor(`Boolean(document.body?.innerText?.includes(${JSON.stringify(runId)}))`, 15_000);
  const token = `tok-${String(Date.now())}`;
  await page.evalJs(`window.__noReloadToken = ${JSON.stringify(token)}`);

  const until = Date.now() + 15_000;
  while (Date.now() < until) {
    if (hasRunTopic(sseEvents, runId, ["automation.run.finished", "automation.run.cancelled"])) break;
    await Bun.sleep(100);
  }
  await page.waitFor(
    `Boolean(document.body?.innerText && (document.body.innerText.includes("Выполнено") || document.body.innerText.includes("Ошибка") || document.body.innerText.includes("Отменено")))`,
    10_000,
  );
  assert.equal(hasRunTopic(sseEvents, runId, ["automation.run.started"]), true);
  assert.equal(hasRunTopic(sseEvents, runId, ["automation.run.finished", "automation.run.cancelled"]), true);
  assert.equal(await page.evalJs<string>("window.__noReloadToken"), token);
  assert.ok((await countRunGetRequests(page)) >= 1);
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
