import { z } from "zod";
import { graphValue } from "../../packages/contracts/graph/src/index.ts";
import { startOperations } from "../../test-support/start-flow-operations.ts";
import { defineEntityTestOperation } from "../../test-support/entity-test-operations.ts";
import { browserWorkspaceCalls, browserWorkspaceOps } from "../../test-support/browser-workspace-operations.ts";
import { UI_HOST_PROTOCOL } from "../../plugins/interface/web/src/live-reload-script.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { launchCdpPage, startBrowserServer, type CdpPage } from "../ui-browser-cdp.test.ts";
import { NO_ABORT, PG_URL, withStorage } from "./pg-helpers.ts";

const TEMPLATE_TRIGGER = '[data-testid="onboarding-template"]';
const SOURCE_TRIGGER = '[data-testid="onboarding-source-type"]';
const SOURCE_LOCATION = '[data-testid="onboarding-source-location"]';
const LANGUAGE = '[data-testid="onboarding-content-language"]';

async function clickText(page: CdpPage, text: string): Promise<void> {
  const clicked = await page.evalJs<boolean>(`(() => {
    const el = [...document.querySelectorAll("button, a")].find((node) => node.textContent?.trim() === ${JSON.stringify(text)});
    if (!el) return false;
    el.click();
    return true;
  })()`);
  assert.equal(clicked, true, `missing button ${text}`);
}

async function setRuLanguage(page: CdpPage, url: string): Promise<void> {
  await page.navigate(`${url}/health`);
  await page.waitFor(`location.origin === ${JSON.stringify(url)} && document.readyState === "complete"`);
  const login = await page.evalJs<number>(`fetch("/api/auth/local", {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}"
  }).then((response) => response.status)`);
  assert.equal(login, 204);
  await page.evalJs(
    `localStorage.setItem("madarch.language", "ru"); localStorage.setItem("madarch.color-theme", "dark");`,
  );
  await page.navigate(url);
  await page.waitFor(`document.querySelectorAll(${JSON.stringify(LANGUAGE)}).length === 2`);
}

async function submitTemplate(page: CdpPage): Promise<void> {
  await page.evalJs(`document.querySelector(${JSON.stringify(TEMPLATE_TRIGGER)}).focus()`);
  await page.pressKey("Enter");
  await page.waitFor(`Boolean(document.querySelector('[data-testid="onboarding-template-product-management"]'))`);
  await page.evalJs(`document.querySelector('[data-testid="onboarding-template-product-management"]').click()`);
  await page.waitFor(
    `document.querySelector(${JSON.stringify(TEMPLATE_TRIGGER)}).getAttribute("aria-label").includes("Система управления продуктом")`,
  );
  await page.evalJs(
    `document.querySelectorAll(${JSON.stringify(LANGUAGE)})[0].closest("form").querySelector('[type="submit"]').click()`,
  );
  await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(SOURCE_TRIGGER)}))`, 25_000);
}

async function setInput(page: CdpPage, selector: string, value: string): Promise<void> {
  await page.evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error("Missing input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
}

async function selectLocalFolder(page: CdpPage): Promise<void> {
  const option = `[...document.querySelectorAll(${JSON.stringify(`${SOURCE_TRIGGER} [role="radio"]`)})].find((item) => item.textContent.trim() === "Локальная папка")`;
  await page.waitFor(`Boolean(${option})`);
  await page.evalJs(`(${option}).click()`);
  await page.waitFor(`(${option})?.getAttribute("aria-checked") === "true"`);
}

async function submitSource(page: CdpPage, selector: string): Promise<void> {
  await page.evalJs(
    `document.querySelector(${JSON.stringify(selector)}).form.querySelector('[type="submit"]').click()`,
  );
}

async function capture(page: CdpPage, stage: string): Promise<void> {
  const dir = process.env.MADARCH_BROWSER_SCREENSHOTS;
  if (!dir) return;
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await page.setViewport(width, height);
    await page.screenshot(path.join(dir, `${stage}-${String(width)}.png`));
  }
}

async function verifyFillOffer(page: CdpPage, url: string, folder: string): Promise<void> {
  await setRuLanguage(page, url);
  await page.evalJs("window.__onboardingDocument = true");
  await submitTemplate(page);
  await selectLocalFolder(page);
  await setInput(page, SOURCE_LOCATION, folder);
  await page.waitFor(`!document.querySelector('form button[type="submit"]').disabled`);
  await submitSource(page, SOURCE_LOCATION);
  const offer = `[...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === "Заполнить сейчас")`;
  await page.waitFor(`(${offer})?.disabled === false && !(${offer})?.hasAttribute("aria-disabled")`, 20_000);
  await capture(page, "offer");
  await clickText(page, "Заполнить сейчас");
  await page.waitFor(`Boolean(document.querySelector('main form [data-testid="workflow-source-block"]'))`);
  await page.waitFor(`document.querySelector("main")?.textContent.includes("Выберите источник")`);
  await capture(page, "form");
  assert.equal(await page.evalJs("window.__onboardingDocument"), true, "the form opens without a document reload");
}

async function observePages(page: CdpPage): Promise<void> {
  await page.evalJs(`(() => {
    window.__workspacePages = {};
    const es = new EventSource("/api/ui/events?host=${UI_HOST_PROTOCOL}");
    for (const event of ["ready", "ui-update"]) es.addEventListener(event, ({ data }) => {
      for (const item of JSON.parse(data).changed) {
        if (item.slot === "page") window.__workspacePages[item.pageId] = item.page.nodes.map((node) => node.props);
      }
    });
  })()`);
  await page.waitFor(`window.__workspacePages.home?.some((props) => props?.template?.operation === "template.state")`);
}

const workspaceCurrent = defineEntityTestOperation(
  "workspace.current",
  z.object({ workspace: z.object({ id: z.string() }) }),
);

async function verifySwitch(page: CdpPage, server: Awaited<ReturnType<typeof startBrowserServer>>): Promise<void> {
  await observePages(page);
  const call = browserWorkspaceCalls(server);
  const { workspace } = await call(workspaceCurrent, {});
  const readProps = () =>
    page
      .evalJs(`["home", "catalog", "object", "automations"].map((id) => window.__workspacePages[id])`)
      .then((raw) => graphValue.array().parse(raw));
  const original = await readProps();
  for (const [index, slot] of ["home", "catalog", "object", "automations"].entries()) {
    const props = original[index];
    if (slot === "catalog" && props === null) continue; // Older compositions lack the catalog slot (ALX-5724).
    assert.ok(Array.isArray(props) && props.some(Boolean), `${slot} has template props`);
  }
  await call(browserWorkspaceOps.create, {
    name: "Development",
    template: "dev-workspace",
  });
  await page.waitFor(`window.__workspacePages.home?.some((props) => props?.template?.operation === "dev.preset")`);
  const next = await readProps();
  for (const [index, slot] of ["home", "catalog"].entries()) {
    if (slot === "catalog" && original[index] === null) continue;
    assert.notDeepEqual(next[index], original[index], `${slot} props follow the new template`);
  }
  assert.deepEqual(next[3], original[3], "both built-in templates share the same automations declaration");
  assert.deepEqual(next[2], original[2], "both templates use the same graph relation binding");
  await call(startOperations.open, { workspaceId: workspace.id });
  await page.waitFor(`window.__workspacePages.home?.some((props) => props?.template?.operation === "template.state")`);
  assert.deepEqual(await readProps(), original);
  assert.equal(await page.evalJs("window.__onboardingDocument"), true);
}

async function changeSchema(query: string): Promise<void> {
  await withStorage("onboarding-composition-schema", 1, async (storage) => {
    const result = await storage.transaction(NO_ABORT(), (tx) => tx.query(query));
    assert.equal(result.outcome, "committed");
  });
}

async function verifyOnboarding(folder: string, pgUrl: string): Promise<void> {
  const server = await startBrowserServer(pgUrl, { MADARCH_SOURCE_LOCAL_ROOTS: folder }, "./.tmp/madarch");
  try {
    const page = await launchCdpPage();
    try {
      await verifyFillOffer(page, server.url, folder);
      await verifySwitch(page, server);
    } finally {
      await page.close();
    }
  } finally {
    await server.stop();
  }
}

void test(
  "first workspace receives template UI slots and opens the fill form without F5",
  { timeout: 90_000 },
  async () => {
    const schema = `onboarding_${crypto.randomUUID().replaceAll("-", "")}`;
    const url = new URL(PG_URL);
    url.searchParams.set("options", `-c search_path=${schema}`);
    await changeSchema(`CREATE SCHEMA ${schema}`);
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-onboarding-composition-"));
    try {
      execFileSync("git", ["init", "--quiet", folder]);
      execFileSync("git", [
        "-C",
        folder,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "fixture",
      ]);
      await verifyOnboarding(folder, url.toString());
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
      await changeSchema(`DROP SCHEMA ${schema} CASCADE`);
    }
  },
);
