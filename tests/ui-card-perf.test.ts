import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

const LONG_TAG = "superlongunbrokentagwithoutanyspaces012345678901234567890123456789";

interface StartupPerf {
  readonly describeCalls: number;
  readonly descriptorCalls: number;
  readonly lang: string;
  readonly sidebarText: string;
}

interface CardSnapshot {
  readonly tags: readonly string[];
  readonly tagsWrap: boolean;
  readonly systemFieldsVariant: string | null;
  readonly systemFieldsCount: number;
  readonly systemFieldsText: string;
  readonly preText: string;
  readonly outgoingLinks: readonly { readonly href: string; readonly text: string }[];
  readonly fullText: string;
  readonly overflowPx: number;
}

interface NetCounts {
  readonly describeCalls: number;
  readonly descriptorCalls: number;
  readonly listCalls: readonly string[];
  readonly getCalls: readonly string[];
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
    tags: ["backend", "ux-fix", LONG_TAG],
    assignee: "alex",
  });
  const taskId = (task.value as { entity?: { id?: string } } | undefined)?.entity?.id ?? "";
  await server.invoke("task.create", {
    requestId: "t-card-empty",
    id: "tsk-empty-tags",
    title: "Task without tags",
    status: "todo",
    priority: "low",
    tags: [],
  });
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

async function readNetCounts(page: CdpPage): Promise<NetCounts> {
  return page.evalJs<NetCounts>(`(() => {
    const urls = performance.getEntriesByType("resource").map((e) => e.name);
    const invokeNames = urls
      .filter((u) => u.includes("/api/operations/invoke?name="))
      .map((u) => decodeURIComponent(new URL(u).searchParams.get("name") ?? ""));
    return {
      describeCalls: urls.filter((u) => u.includes("/api/operations/describe")).length,
      descriptorCalls: urls.filter((u) => u.includes("/api/operations?include=descriptors")).length,
      listCalls: invokeNames.filter((n) => n.endsWith(".list")),
      getCalls: invokeNames.filter((n) => n.endsWith(".get")),
    };
  })()`);
}

async function measureStartup(page: CdpPage, url: string): Promise<StartupPerf> {
  await page.navigate(url);
  await page.waitFor('document.querySelector("[data-testid=ui-shell]")');
  await page.evalJs('localStorage.setItem("madarch.language", "ru"); location.reload();');
  await page.waitFor(
    'document.documentElement.lang === "ru" && Boolean(document.querySelector("#app-nav a")) && !document.querySelector("#workspace")?.textContent?.includes("Загрузка")',
  );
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
    const tagEls = [...root.querySelectorAll("[data-testid=object-tags] .ui-badge")];
    const sys = root.querySelector("dl[data-testid=object-system-fields]");
    const links = [...root.querySelectorAll("a[href^='#collection/milestone.list/']")].map((a) => ({
      href: a.getAttribute("href") ?? "",
      text: a.textContent?.trim() ?? "",
    }));
    const preText = [...root.querySelectorAll("pre")].map((p) => p.textContent ?? "").join("\\n");
    return {
      tags: tagEls.map((el) => el.textContent?.trim() ?? ""),
      tagsWrap: tagEls.every((el) => el.getAttribute("data-wrap") === "true"),
      systemFieldsVariant: sys?.getAttribute("data-variant") ?? null,
      systemFieldsCount: sys ? sys.querySelectorAll("div").length : 0,
      systemFieldsText: sys?.textContent ?? "",
      preText,
      outgoingLinks: links,
      fullText: root.textContent ?? "",
      overflowPx: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  })()`);
}

async function assertThemeAndCard(page: CdpPage, taskId: string, msId: string, theme: "light" | "dark") {
  await page.evalJs(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
  const card = await inspectCard(page, taskId, msId);
  assert.deepEqual(card.tags, ["backend", "ux-fix", LONG_TAG], `${theme}: tags should render as badges`);
  assert.equal(card.tagsWrap, true, `${theme}: tag badges must enable wrap mode`);
  assert.equal(card.systemFieldsVariant, "compact", `${theme}: system fields must use base ui.definition-list compact`);
  assert.ok(card.systemFieldsCount >= 4, `${theme}: system fields should be grouped compactly`);
  assert.match(card.systemFieldsText, /tsk-4eff885d-card/);
  assert.equal(card.preText.includes("ux-fix"), false, `${theme}: tags must not be raw JSON`);
  assert.equal(card.outgoingLinks.length, 1, `${theme}: outgoing relation should have clickable link`);
  assert.equal(card.outgoingLinks[0]?.text, "Release 1.0", `${theme}: outgoing relation should show title`);
  assert.match(card.fullText, /Исходящие связи.*Часть.*Release 1\.0/);
  assert.equal(card.fullText.includes("partOf"), false, `${theme}: relation type should be localized`);
  assert.ok(card.overflowPx <= 0, `${theme}: page must not horizontally overflow (got +${String(card.overflowPx)}px)`);
}

async function assertDetailSheetAt390(page: CdpPage, msId: string) {
  await page.evalJs('location.hash = "#collection/task.list"');
  await page.waitFor('document.querySelector(".ui-table tbody tr")');
  await page.evalJs(`(() => {
    const row = [...document.querySelectorAll(".ui-table tbody tr")].find((r) => r.textContent?.includes("Fix UX card"));
    row?.querySelector("td button")?.click();
  })()`);
  await page.waitFor(`Boolean(document.querySelector('.sheet-drawer a[href="#collection/milestone.list/${msId}"]'))`);
  const sheet = await page.evalJs<{ overflowPx: number; sheetOverflowPx: number; wrapped: boolean }>(`(() => {
    const drawer = document.querySelector(".sheet-drawer");
    const badges = [...(drawer?.querySelectorAll("[data-testid=sheet-tags] .ui-badge") ?? [])];
    return {
      overflowPx: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      sheetOverflowPx: drawer ? drawer.scrollWidth - drawer.clientWidth : 0,
      wrapped: badges.length === 3 && badges.every((b) => b.getAttribute("data-wrap") === "true"),
    };
  })()`);
  assert.equal(sheet.wrapped, true, "sheet tag badges must enable wrap mode");
  assert.ok(sheet.overflowPx <= 0, `390px sheet must not overflow page (+${String(sheet.overflowPx)}px)`);
  assert.ok(sheet.sheetOverflowPx <= 0, `390px sheet must not overflow drawer (+${String(sheet.sheetOverflowPx)}px)`);
}

async function assertStartupAndList(page: CdpPage, url: string) {
  const perf = await measureStartup(page, url);
  assert.equal(perf.describeCalls, 0, "expected 0 /api/operations/describe calls on startup");
  assert.equal(
    perf.descriptorCalls,
    1,
    `expected exactly 1 descriptor batch call, got ${String(perf.descriptorCalls)}`,
  );
  assert.equal(perf.lang, "ru");
  assert.equal(perf.sidebarText.includes("ENTITIES"), false, "sidebar must not mix English ENTITIES");
  assert.equal(perf.sidebarText.includes("Tasks"), false, "sidebar must not mix English Tasks");
  await page.evalJs('location.hash = "#collection/task.list"');
  await page.waitFor('document.querySelector(".ui-table")');
  const listText = await page.evalJs<string>('document.querySelector("#workspace")?.textContent ?? ""');
  assert.match(listText, /Название.*Статус.*Приоритет/);
  assert.match(listText, /2 записи/);
  assert.equal(listText.includes("records"), false, "table footer must not mix English records");
}

void test(
  "ALX-4849: exact startup batch=1, card-open point-lookup, compact definition-list, wrapped tags at 390px",
  { timeout: 60_000 },
  async () => {
    const server = await startMemoryWebServer();
    const page = await launchCdpPage();
    try {
      const { msId, taskId } = await seedWorkspace(server);
      await page.setViewport(1440, 900);
      await assertStartupAndList(page, server.url);
      const beforeSheet = await readNetCounts(page);
      await assertDetailSheetAt390(page, msId);
      const afterSheet = await readNetCounts(page);
      assert.equal(afterSheet.describeCalls, 0, "0 describe calls after opening detail sheet");
      assert.equal(afterSheet.descriptorCalls, 1, "still exactly 1 descriptor batch call after opening detail sheet");
      assert.ok(afterSheet.getCalls.includes("milestone.get"), "sheet relation link resolved via milestone.get");
      assert.equal(
        afterSheet.listCalls.length - beforeSheet.listCalls.length,
        0,
        "sheet relation resolution must trigger 0 *.list calls",
      );
      await assertThemeAndCard(page, taskId, msId, "light");
      const afterCard = await readNetCounts(page);
      assert.equal(afterCard.describeCalls, 0, "0 describe calls after opening card");
      assert.equal(afterCard.descriptorCalls, 1, "still exactly 1 descriptor batch call after opening card");
      await page.setViewport(390, 844);
      await assertThemeAndCard(page, taskId, msId, "dark");
      await assertDetailSheetAt390(page, msId);
    } finally {
      await page.close();
      await server.stop();
    }
  },
);
