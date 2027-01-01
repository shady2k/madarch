import { z } from "zod";
import { defineEntityTestOperation } from "../../test-support/entity-test-operations.ts";
import { browserWorkspaceCalls, browserWorkspaceOps as ops } from "../../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startBrowserServer, type CdpPage } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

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

const buttonByText = (text: string) =>
  `[...document.querySelectorAll("button, a.ui-button")].find((b) => (b.textContent || "").trim() === ${JSON.stringify(text)})`;

async function openEditor(page: CdpPage): Promise<void> {
  await clickCenter(page, buttonByText("Edit"));
  await page.waitFor(`Boolean(document.querySelector("[role='dialog']"))`);
}

async function assertModalLayout(page: CdpPage): Promise<void> {
  const opened = await page.evalJs<{
    title: string;
    width: number;
    cardVisible: boolean;
    hasStatement: boolean;
    buttonTexts: string[];
  }>(`(() => {
    const dialog = document.querySelector("[role='dialog']");
    const card = document.querySelector("[data-region='title']");
    return {
      title: dialog.textContent || "",
      width: dialog.getBoundingClientRect().width,
      cardVisible: Boolean(card && card.getBoundingClientRect().height > 0),
      hasStatement: [...dialog.querySelectorAll("label")].some((l) => (l.textContent || "").includes("Statement")),
      buttonTexts: [...dialog.querySelectorAll("button")].map((b) => (b.textContent || "").trim()),
    };
  })()`);
  assert.ok(opened.title.includes("Edit object"), opened.title);
  assert.ok(opened.width >= 420 && opened.width <= 760, `dialog width ${String(opened.width)}`);
  assert.equal(opened.cardVisible, true, "card stays rendered behind the modal");
  assert.equal(opened.hasStatement, true, "edit fields render inside the modal");
  assert.ok(opened.buttonTexts.includes("Save changes"), opened.buttonTexts.join(","));
}

async function fillStatement(page: CdpPage, statement: string): Promise<void> {
  await page.waitFor(`Boolean(document.querySelector("[role='dialog'] input"))`);
  const changed = await page.evalJs<boolean>(`(() => {
    const dialog = document.querySelector("[role='dialog']");
    const labels = [...dialog.querySelectorAll("label")];
    const label = labels.find((l) => (l.textContent || "").includes("Statement"));
    const input = label?.querySelector("input");
    if (!input) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(statement)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  assert.equal(changed, true, "statement input found in modal");
}

async function editStatement(page: CdpPage): Promise<void> {
  await openEditor(page);
  await fillStatement(page, "Updated in modal");
  await clickCenter(page, buttonByText("Save changes"));
  await page.waitFor(`!document.querySelector("[role='dialog']")`);
  await page.waitFor(`document.body?.textContent.includes("Updated in modal")`);
  assert.equal(await page.evalJs(`Boolean(document.querySelector("[data-region='title']"))`), true);
}

async function assertAboutTypePage(page: CdpPage): Promise<void> {
  await clickCenter(page, buttonByText("About type and relations"));
  await page.waitFor(`Boolean(document.querySelector('[data-testid="catalog-type-page"]'))`);
  assert.equal(await page.evalJs(`Boolean(document.querySelector("[role='dialog']"))`), false);
  assert.equal(await page.evalJs(`location.hash.includes("type=requirement.list")`), true);
  await page.waitFor(`Boolean(document.querySelector('[data-testid="type-schema-diagram"]'))`);
  assert.equal(await page.evalJs(`Boolean(document.querySelector('[data-testid="type-page-tabs-records"]'))`), true);
}

async function login(page: CdpPage): Promise<void> {
  assert.equal(
    await page.evalJs(
      `fetch("/api/auth/local", {method: "POST", headers: {"content-type": "application/json"}, body: "{}"}).then(r => r.status)`,
    ),
    204,
  );
  await page.evalJs(`setTimeout(() => location.reload(), 0); true`);
}

const requirementGet = defineEntityTestOperation(
  "requirement.get",
  z.object({ entity: z.object({ statement: z.string() }) }),
);

void test("ALX-5467 object card edit opens a modal and ⓘ opens the full type page", { timeout: 45_000 }, async () => {
  const server = await startBrowserServer(PG_URL);
  const page = await launchCdpPage();
  try {
    await browserWorkspaceCalls(server)(ops.create, {
      name: "Object modal",
      template: "product-management",
      contentLanguage: "en",
    });
    const created = await browserWorkspaceCalls(server)(ops.requirement.create, {
      requestId: "req-modal-1",
      identifier: "REQ-MODAL",
      statement: "Original statement",
      type: "functional",
      priority: "must",
      status: "draft",
    });
    const entity = created.value.entity;
    assert.ok(entity.id, "created requirement must have an id");
    await page.navigate(
      `${server.url}/?testLanguage=en#object/${encodeURIComponent("doc.requirement")}/${encodeURIComponent(entity.id)}`,
    );
    await login(page);
    await page.waitFor(`Boolean(document.querySelector("[data-region='title']"))`);
    await page.waitFor(`document.body?.textContent.includes("Original statement")`, 20000);
    await openEditor(page);
    await assertModalLayout(page);
    await clickCenter(page, `document.querySelector("[role='dialog'] button[aria-label='Close']")`);
    await page.waitFor(`!document.querySelector("[role='dialog']")`);
    assert.equal(await page.evalJs(`Boolean(document.querySelector("[data-region='title']"))`), true);
    await editStatement(page);
    await assertAboutTypePage(page);
  } finally {
    await page.close();
    await server.stop();
  }
});

async function seedConcurrentEditor(server: Awaited<ReturnType<typeof startBrowserServer>>) {
  await browserWorkspaceCalls(server)(ops.create, {
    name: "Concurrent editors",
    template: "product-management",
    contentLanguage: "en",
  });
  const created = await browserWorkspaceCalls(server)(ops.requirement.create, {
    requestId: "concurrent-create",
    identifier: "REQ-CONCURRENT",
    statement: "Original statement",
    type: "functional",
    priority: "must",
    status: "draft",
  });
  const { id } = created.value.entity;
  const url = `${server.url}/?testLanguage=en#object/${encodeURIComponent("doc.requirement")}/${encodeURIComponent(id)}`;
  return { url, id };
}

async function assertVersionConflict(second: CdpPage, writeStatus: number | undefined) {
  assert.equal(writeStatus, 409);
  assert.equal(
    await second.evalJs(`document.querySelector("[role=dialog] [role=alert]").textContent`),
    "Another tab or user changed this record. Your draft is still in the form. Copy it before reloading to see the latest version.",
  );
  assert.equal(
    await second.evalJs(
      `[...document.querySelectorAll("[role=dialog] input")].some((input) => input.value === "Second edit stays in the form")`,
    ),
    true,
  );
}

void test("ALX-5532 second editor receives HTTP 409 and keeps its draft", { timeout: 90_000 }, async () => {
  const server = await startBrowserServer(PG_URL);
  const pages: CdpPage[] = [];
  try {
    const { url, id } = await seedConcurrentEditor(server);
    let writeStatus: number | undefined;
    const first = await launchCdpPage();
    pages.push(first);
    const second = await launchCdpPage((method, params) => {
      const response = params.response as { url?: string; status?: number } | undefined;
      if (method === "Network.responseReceived" && response?.url?.endsWith("name=requirement.update")) {
        writeStatus = response.status;
      }
    });
    pages.push(second);
    for (const page of pages) {
      await page.navigate(url);
      await page.waitFor(`location.origin === ${JSON.stringify(server.url)} && document.body`);
      await login(page);
      await page.waitFor(`document.body?.textContent.includes("Original statement")`, 20000);
      await openEditor(page);
    }
    await fillStatement(first, "First edit wins");
    await fillStatement(second, "Second edit stays in the form");
    await clickCenter(first, buttonByText("Save changes"));
    await first.waitFor(
      `!document.querySelector("[role=dialog]") && document.body?.textContent.includes("First edit wins")`,
    );
    await clickCenter(second, buttonByText("Save changes"));
    await second.waitFor(`document.querySelector("[role=dialog] [role=alert]")`);
    await assertVersionConflict(second, writeStatus);
    const persisted = await browserWorkspaceCalls(server)(requirementGet, { id });
    assert.equal(persisted.entity.statement, "First edit wins");
  } finally {
    await Promise.all(pages.map((page) => page.close()));
    await server.stop();
  }
});
