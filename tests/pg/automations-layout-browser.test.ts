import { graphRow } from "../../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "../../test-support/entity-test-operations.ts";
import { browserWorkspaceCalls, browserWorkspaceOps } from "../../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startBrowserServer, type CdpPage } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

const createRule = defineEntityTestOperation("automation.rule.create", graphRow);
const RULE_TITLE = "Проверка источников";
const RULE_ROW = `[...document.querySelectorAll("[data-testid='mobile-record-row']")]
  .find(row => row.textContent.includes(${JSON.stringify(RULE_TITLE)}))`;
const SWITCH = `(${RULE_ROW})?.querySelector("button[role='switch']")`;
const RUN = `[...((${RULE_ROW})?.querySelectorAll("button") ?? [])].find(button => button.textContent.trim() === "Запустить")`;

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
    const runBtn = ${RUN};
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
    fullWidth: boolean;
    overflow: boolean;
    checked: string | null;
    switchNextToTitle: boolean;
  }>(`(() => {
    const wrap = document.querySelector("[data-testid='record-summary-list']");
    const sw = ${SWITCH};
    const row = sw?.closest(${JSON.stringify(rowSelector)});
    const titleBtn = row?.querySelector("button:not([role='switch'])");
    const swRect = sw?.getBoundingClientRect();
    const titleRect = titleBtn?.getBoundingClientRect();
    return {
      fullWidth: Boolean(wrap && wrap.getBoundingClientRect().width >= (wrap.parentElement?.clientWidth ?? Infinity) - 1),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      checked: sw?.getAttribute("aria-checked") ?? null,
      switchNextToTitle: Boolean(swRect && titleRect && titleRect.left - swRect.right >= 0 && titleRect.left - swRect.right <= 24),
    };
  })()`);
}

async function verifyDesktopAutomations(page: CdpPage, url: string): Promise<void> {
  await page.setViewport(1440, 900);
  await page.navigate(`${url}/health`);
  await page.waitFor("location.protocol === 'http:' && document.readyState === 'complete'");
  const login = await page.evalJs<number>(`fetch("/api/auth/local", {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}"
  }).then(r => r.status)`);
  assert.equal(login, 204);
  await page.evalJs(
    `localStorage.setItem("madarch.language", "ru"); localStorage.setItem("madarch.color-theme", "dark");`,
  );
  await page.navigate(`${url}/?layout=rules#automations`);
  await page.waitFor(`Boolean(${SWITCH})`, 30_000);
  const layout = await measureRowLayout(page, "[data-testid='mobile-record-row']");
  assert.equal(layout.overflow, false, "desktop automations must not overflow horizontally");
  assert.equal(layout.fullWidth, true, "desktop rule list must fill the collection");
  assert.equal(await page.evalJs(`document.querySelector("[data-testid='record-summary-list'] table")`), null);
  assert.equal(layout.checked, "false");
  assert.equal(layout.switchNextToTitle, true, "switch must sit next to title");
  await assertDisabledReasonAccessible(page);
  await clickCenter(page, SWITCH);
  await page.waitFor(`(${SWITCH})?.getAttribute("aria-checked") === "true"`, 5_000);
  const runEnabled = await page.evalJs<boolean>(`(${RUN})?.disabled === false`);
  assert.equal(runEnabled, true, "Run button must become enabled after toggling rule on");
  await clickCenter(page, RUN);
  await page.waitFor(`location.hash.startsWith("#automations/") && location.hash.endsWith("/run")`, 5_000);
  await page.navigate(`${url}/?layout=reloaded#automations`);
  await page.waitFor(`(${SWITCH})?.getAttribute("aria-checked") === "true"`, 10_000);
}

async function verifyMobileAutomations(page: CdpPage): Promise<void> {
  await page.setViewport(390, 844);
  await page.waitFor(`Boolean(document.querySelector("[data-testid='record-summary-list']"))`, 5_000);
  const layout = await measureRowLayout(page, "[data-testid='mobile-record-row']");
  assert.equal(layout.overflow, false, "mobile automations must not overflow horizontally");
  assert.equal(layout.fullWidth, true, "mobile rule list must fill the collection");
  assert.equal(layout.switchNextToTitle, true, "mobile switch must sit next to title");
  await clickCenter(page, SWITCH);
  await page.waitFor(`(${SWITCH})?.getAttribute("aria-checked") === "false"`, 5_000);
  await assertDisabledReasonAccessible(page);
}

void test(
  "browser regression: automations rule toggle persists state, Run button and hint work at 1440x900 and 390x844",
  { timeout: 90_000 },
  async () => {
    const server = await startBrowserServer(PG_URL);
    try {
      await browserWorkspaceCalls(server)(browserWorkspaceOps.create, {
        name: "Automations Test",
        id: `automations-layout-${crypto.randomUUID()}`,
        template: "product-management",
      });
      await browserWorkspaceCalls(server)(createRule, {
        name: RULE_TITLE,
        enabled: false,
        trigger: { manual: true },
        operation: "fill.run",
        input: { source: {} },
      });
      const page = await launchCdpPage();
      try {
        await verifyDesktopAutomations(page, server.url);
        await verifyMobileAutomations(page);
      } finally {
        await page.close();
      }
    } finally {
      await server.stop();
    }
  },
);
