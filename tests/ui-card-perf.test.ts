import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

interface StartupPerf {
  readonly describeCalls: number;
  readonly descriptorCalls: number;
  readonly lang: string;
  readonly sidebarText: string;
}

interface CardSnapshot {
  readonly tags: readonly string[];
  readonly systemFieldsCount: number;
  readonly systemFieldsText: string;
  readonly preText: string;
  readonly outgoingLinks: readonly { readonly href: string; readonly text: string }[];
  readonly fullText: string;
}

async function seedWorkspace(server: Awaited<ReturnType<typeof startMemoryWebServer>>) {
  await server.invoke("workspace.create", { name: "Card Perf", template: "product-management", language: "ru" });
  const ms = await server.invoke("milestone.create", {
    requestId: "m-card-1",
    identifier: "M-CARD",
    name: "Release 1.0",
    status: "active",
  });
  const msId = (ms.value as { entity?: { id?: string } } | undefined)?.entity?.id ?? "";
  const task = await server.invoke("task.create", {
    requestId: "t-card-1",
    id: "tsk-4eff885d-card",
    title: "Fix UX card",
    summary: "Short summary",
    body: "Make tags readable",
    status: "in_progress",
    priority: "high",
    tags: ["backend", "ux-fix"],
    assignee: "alex",
  });
  const taskId = (task.value as { entity?: { id?: string } } | undefined)?.entity?.id ?? "";
  await server.invoke("task.relation.link", {
    requestId: "r-card-1",
    fromId: taskId,
    toId: msId,
    relationType: "partOf",
    note: "Main milestone",
  });
  assert.ok(msId && taskId, "seeded ids missing");
  return { msId, taskId };
}

async function measureStartup(page: CdpPage, url: string): Promise<StartupPerf> {
  await page.navigate(url);
  await page.waitFor('document.querySelector("[data-testid=ui-shell]")');
  await page.evalJs('localStorage.setItem("madarch.language", "ru"); location.reload();');
  await page.waitFor('document.documentElement.lang === "ru" && document.querySelector("#app-nav")');
  await new Promise((r) => setTimeout(r, 400));
  return page.evalJs<StartupPerf>(`(() => {
    const urls = performance.getEntriesByType("resource").map((e) => e.name);
    return {
      describeCalls: urls.filter((u) => u.includes("/api/operations/describe")).length,
      descriptorCalls: urls.filter((u) => u.includes("/api/operations?include=descriptors")).length,
      lang: document.documentElement.lang,
      sidebarText: document.querySelector("#app-nav")?.textContent ?? "",
    };
  })()`);
}

async function inspectCard(page: CdpPage, taskId: string, msId: string): Promise<CardSnapshot> {
  await page.evalJs(`location.hash = ${JSON.stringify(`#collection/task.list/${taskId}`)}`);
  await page.waitFor('document.querySelector(".ui-object-page h1")');
  await page.waitFor(`Boolean(document.querySelector('a[href="#collection/milestone.list/${msId}"]'))`);
  return page.evalJs<CardSnapshot>(`(() => {
    const root = document.querySelector(".ui-object-page");
    const tagEls = [...root.querySelectorAll("[data-testid=object-tags] span")].slice(1);
    const sys = root.querySelector("[data-testid=object-system-fields]");
    const links = [...root.querySelectorAll("a[href^='#collection/milestone.list/']")].map((a) => ({
      href: a.getAttribute("href") ?? "",
      text: a.textContent?.trim() ?? "",
    }));
    const preText = [...root.querySelectorAll("pre")].map((p) => p.textContent ?? "").join("\\n");
    return {
      tags: tagEls.map((el) => el.textContent?.trim() ?? ""),
      systemFieldsCount: sys ? sys.querySelectorAll("div").length : 0,
      systemFieldsText: sys?.textContent ?? "",
      preText,
      outgoingLinks: links,
      fullText: root.textContent ?? "",
    };
  })()`);
}

async function assertThemeAndCard(page: CdpPage, taskId: string, msId: string, theme: "light" | "dark") {
  await page.evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
  const card = await inspectCard(page, taskId, msId);
  assert.deepEqual(card.tags, ["backend", "ux-fix"], `${theme}: tags should render as readable badges`);
  assert.ok(card.systemFieldsCount >= 4, `${theme}: system fields should be grouped compactly`);
  assert.match(card.systemFieldsText, /tsk-4eff885d-card/);
  assert.equal(card.preText.includes("ux-fix"), false, `${theme}: tags must not be raw JSON`);
  assert.equal(card.outgoingLinks.length, 1, `${theme}: outgoing relation should have clickable link`);
  assert.equal(card.outgoingLinks[0]?.text, "Release 1.0", `${theme}: outgoing relation should show title`);
  assert.match(card.fullText, /Исходящие связи.*Часть.*Release 1\.0/);
  assert.equal(card.fullText.includes("partOf"), false, `${theme}: relation type should be localized`);
}

void test(
  "ALX-4849: startup describe count <= 1, object-page card UX, and unified RU locale on light & dark",
  { timeout: 60_000 },
  async () => {
    const server = await startMemoryWebServer();
    const page = await launchCdpPage();
    try {
      const { msId, taskId } = await seedWorkspace(server);
      await page.setViewport(1440, 900);
      const perf = await measureStartup(page, server.url);
      assert.equal(perf.describeCalls, 0, "expected 0 /api/operations/describe calls on startup");
      assert.ok(perf.descriptorCalls <= 1, `expected <= 1 descriptor batch call, got ${String(perf.descriptorCalls)}`);
      assert.equal(perf.lang, "ru");
      assert.equal(perf.sidebarText.includes("ENTITIES"), false, "sidebar must not mix English ENTITIES");
      assert.equal(perf.sidebarText.includes("Tasks"), false, "sidebar must not mix English Tasks");

      await page.evalJs('location.hash = "#collection/task.list"');
      await page.waitFor('document.querySelector(".ui-table")');
      const listText = await page.evalJs<string>('document.querySelector("#workspace")?.textContent ?? ""');
      assert.match(listText, /Название.*Статус.*Приоритет/);
      assert.match(listText, /1 запись/);
      assert.equal(listText.includes("records"), false, "table footer must not mix English records");

      await assertThemeAndCard(page, taskId, msId, "light");
      await page.setViewport(390, 844);
      await assertThemeAndCard(page, taskId, msId, "dark");
    } finally {
      await page.close();
      await server.stop();
    }
  },
);
