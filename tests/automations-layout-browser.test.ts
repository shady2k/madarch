import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

const AUTOMATION_OPS = [
  { name: "automation.rule.list", owner: "automation-operations", description: "List rules" },
  { name: "automation.run.list", owner: "automation-operations", description: "List runs" },
  { name: "automation.rule.update", owner: "automation-operations", description: "Update rule" },
  { name: "automation.run.start", owner: "automation-operations", description: "Start run" },
];

type RuleState = {
  ruleId: string;
  revision: string;
  name: string;
  enabled: boolean;
  trigger: { topic: string };
  operation: string;
  input: Record<string, unknown>;
};

function createRuleHandler() {
  let rev = 1;
  let rule: RuleState = {
    ruleId: "r-sources",
    revision: "rev-1",
    name: "Проверка источников",
    enabled: false,
    trigger: { topic: "source.changed" },
    operation: "workspace.read",
    input: { keepMe: true },
  };
  return async (op: string, req: Request): Promise<Response | null> => {
    if (op === "automation.rule.list") return Response.json({ value: { items: [rule] } });
    if (op === "automation.run.list") return Response.json({ value: { items: [] } });
    if (op === "automation.rule.update") {
      const body = (await req.json()) as { id?: string; revision?: string; enabled?: boolean };
      if (body.revision !== rule.revision) return Response.json({ error: "Automation rule changed" }, { status: 409 });
      rev += 1;
      rule = { ...rule, enabled: Boolean(body.enabled), revision: `rev-${String(rev)}` };
      return Response.json({ value: { outcome: "committed", value: rule } });
    }
    if (op === "automation.run.start")
      return Response.json({ value: { outcome: "committed", value: { runId: "run-1" } } });
    return null;
  };
}

function rewriteHeaders(req: Request, targetUrl: string): Headers {
  const targetOrigin = new URL(targetUrl).origin;
  const headers = new Headers(req.headers);
  headers.set("host", new URL(targetUrl).host);
  if (headers.has("origin")) headers.set("origin", targetOrigin);
  if (headers.has("referer")) headers.set("referer", `${targetOrigin}/`);
  return headers;
}

function startAutomationsProxy(targetUrl: string) {
  const handleInvoke = createRuleHandler();
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/operations/invoke") {
        const res = await handleInvoke(url.searchParams.get("name") ?? "", req);
        if (res) return res;
      }
      const upstream = new URL(url.pathname + url.search, targetUrl);
      const upstreamRes = await fetch(upstream, {
        method: req.method,
        headers: rewriteHeaders(req, targetUrl),
        body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
      });
      if (url.pathname === "/api/operations" && upstreamRes.ok) {
        const list = (await upstreamRes.json()) as { name: string }[];
        return Response.json([...list, ...AUTOMATION_OPS]);
      }
      return upstreamRes;
    },
  });
  return { url: `http://127.0.0.1:${String(server.port)}`, stop: () => server.stop(true) };
}

async function clickCenter(page: CdpPage, selectorJs: string): Promise<void> {
  const pt = await page.evalJs<{ x: number; y: number } | null>(`(async () => {
    const el = ${selectorJs};
    if (!el) return null;
    el.scrollIntoView({ block: "center" });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
  })()`);
  assert.ok(pt, `clickable element not found: ${selectorJs}`);
  await page.clickPoint(pt.x, pt.y);
}

async function assertDisabledReasonAccessible(page: CdpPage): Promise<void> {
  const info = await page.evalJs<{
    disabled: boolean;
    describedBy: string | null;
    reasonText: string;
    tabIndex: number;
    focused: boolean;
  }>(`(() => {
    const runBtn = [...document.querySelectorAll("button")].find((b) => /Запустить|Run/.test(b.textContent || ""));
    if (!runBtn) throw new Error("Run button not found");
    const id = runBtn.getAttribute("aria-describedby");
    const reason = id ? document.getElementById(id) : null;
    if (reason) reason.focus();
    return {
      disabled: runBtn.disabled,
      describedBy: id,
      reasonText: reason?.textContent || "",
      tabIndex: reason?.tabIndex ?? -1,
      focused: Boolean(reason && document.activeElement === reason),
    };
  })()`);
  assert.equal(info.disabled, true, "Run button must be disabled when rule is off");
  assert.ok(info.describedBy, "disabled Run button must set aria-describedby");
  assert.match(info.reasonText, /Сначала включите правило|Enable the rule first/);
  assert.ok(info.tabIndex >= 0, "disabled reason must be keyboard focusable");
  assert.equal(info.focused, true, "disabled reason must accept keyboard focus");
}

async function measureRowLayout(page: CdpPage, rowSelector: string) {
  return page.evalJs<{
    wrapWidth: number;
    overflow: boolean;
    checked: string | null;
    switchNextToTitle: boolean;
  }>(`(() => {
    const wrap = document.querySelector(".ui-table-wrap");
    const sw = document.querySelector("button[role='switch']");
    const row = sw?.closest(${JSON.stringify(rowSelector)});
    const titleBtn = row?.querySelector("button:not([role='switch'])");
    const swRect = sw?.getBoundingClientRect();
    const titleRect = titleBtn?.getBoundingClientRect();
    return {
      wrapWidth: Math.round(wrap?.getBoundingClientRect().width ?? 0),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      checked: sw?.getAttribute("aria-checked") ?? null,
      switchNextToTitle: Boolean(swRect && titleRect && titleRect.left - swRect.right >= 0 && titleRect.left - swRect.right <= 24),
    };
  })()`);
}

async function verifyDesktopAutomations(page: CdpPage, url: string): Promise<void> {
  await page.setViewport(1440, 900);
  await page.navigate(`${url}/#automations`);
  await page.waitFor(`Boolean(document.querySelector("button[role='switch']"))`, 10_000);
  const layout = await measureRowLayout(page, "tr");
  assert.equal(layout.overflow, false, "desktop automations must not overflow horizontally");
  assert.ok(
    layout.wrapWidth > 0 && layout.wrapWidth <= 760,
    `compact table must be <= 760px, got ${String(layout.wrapWidth)}`,
  );
  assert.equal(layout.checked, "false");
  assert.equal(layout.switchNextToTitle, true, "switch must sit next to title");
  await assertDisabledReasonAccessible(page);
  await clickCenter(page, `document.querySelector("button[role='switch']")`);
  await page.waitFor(`document.querySelector("button[role='switch']")?.getAttribute("aria-checked") === "true"`, 5_000);
  const runEnabled = await page.evalJs<boolean>(
    `Boolean([...document.querySelectorAll("button")].find((b) => /Запустить|Run/.test(b.textContent || "") && !b.disabled))`,
  );
  assert.equal(runEnabled, true, "Run button must become enabled after toggling rule on");
  await page.navigate("about:blank");
  await page.navigate(`${url}/#automations`);
  await page.waitFor(
    `document.querySelector("button[role='switch']")?.getAttribute("aria-checked") === "true"`,
    10_000,
  );
}

async function verifyMobileAutomations(page: CdpPage): Promise<void> {
  await page.setViewport(390, 844);
  await page.waitFor(`Boolean(document.querySelector("[data-testid='mobile-record-list']"))`, 5_000);
  const layout = await measureRowLayout(page, "[data-testid='mobile-record-row']");
  assert.equal(layout.overflow, false, "mobile automations must not overflow horizontally");
  assert.equal(layout.switchNextToTitle, true, "mobile switch must sit next to title");
  await clickCenter(page, `document.querySelector("button[role='switch']")`);
  await page.waitFor(
    `document.querySelector("button[role='switch']")?.getAttribute("aria-checked") === "false"`,
    5_000,
  );
  await assertDisabledReasonAccessible(page);
}

void test(
  "browser regression: automations rule toggle persists state, Run button and hint work at 1440x900 and 390x844",
  { timeout: 90_000 },
  async () => {
    const server = await startMemoryWebServer();
    const proxy = startAutomationsProxy(server.url);
    const page = await launchCdpPage();
    try {
      await server.invoke("workspace.create", {
        name: "Automations Test",
        template: "product-management",
        language: "ru",
      });
      await verifyDesktopAutomations(page, proxy.url);
      await verifyMobileAutomations(page);
    } finally {
      await page.close();
      await proxy.stop();
      await server.stop();
    }
  },
);
