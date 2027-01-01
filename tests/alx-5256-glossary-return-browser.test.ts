import { browserWorkspaceCalls, browserWorkspaceOps as ops } from "../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

async function seedRules(server: Awaited<ReturnType<typeof startMemoryWebServer>>) {
  await browserWorkspaceCalls(server)(ops.createRule, {
    requestId: "r-ok",
    identifier: "RULE-0003",
    statement: "Core rule",
    rationale: "Keep kernel small",
    status: "active",
  });
  for (let i = 0; i < 5; i++) {
    await browserWorkspaceCalls(server)(ops.createRule, {
      requestId: `r-d-${String(i)}`,
      identifier: `RULE-9${String(i)}`,
      statement: `Distractor ${String(i)}`,
      rationale: "Mentions RULE-0003 in prose",
      status: "active",
    });
  }
}

async function seedGlossary(server: Awaited<ReturnType<typeof startMemoryWebServer>>) {
  await browserWorkspaceCalls(server)(ops.create, {
    name: "Glossary Return Test",
    template: "product-management",
    plugins: ["glossary-term", "directory"],
    language: "ru",
  });
  await seedRules(server);
  await browserWorkspaceCalls(server)(ops.createDirectory, { requestId: "dir-1", path: "packages/kernel" });
  await browserWorkspaceCalls(server)(ops.createGlossaryTerm, {
    requestId: "gt-1",
    identifier: "microkernel",
    name: "Микроядро",
    definition: "Минимальное ядро по RULE-0003 в packages/kernel (см. NOPE-999).",
    synonyms: ["ядро"],
    context: "Архитектура",
    status: "active",
  });
  await browserWorkspaceCalls(server)(ops.createGlossaryTerm, {
    requestId: "gt-2",
    identifier: "monolith",
    name: "Монолит",
    definition: "Устаревший термин",
    status: "deprecated",
  });
}

async function selectBoardAndActiveFilter(page: CdpPage, url: string) {
  await page.navigate(`${url}/`);
  await page.waitFor(`Boolean(document.body)`);
  await page.evalJs(`localStorage.setItem("madarch.language", "ru"); location.hash = "#glossary"; location.reload();`);
  await page.waitFor(
    `document.body?.textContent?.includes("Микроядро") && document.body?.textContent?.includes("Монолит")`,
  );
  const menuPt = await page.evalJs<{ x: number; y: number }>(
    `(() => { const r = document.querySelector("[data-testid=glossary-view-menu]").getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
  );
  await page.clickPoint(menuPt.x, menuPt.y);
  await page.waitFor(`Boolean(document.querySelector("[role=menu] [role=menuitemradio]"))`);
  const boardPt = await page.evalJs<{ x: number; y: number }>(
    `(() => { const el = [...document.querySelectorAll("[role=menu] [role=menuitemradio]")].find((n) => (n.textContent || "").includes("Доска")); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
  );
  await page.clickPoint(boardPt.x, boardPt.y);
  await page.waitFor(`location.hash.includes("view=board")`);
  await page.evalJs(
    `(() => { [...document.querySelectorAll("button")].find((b) => (b.textContent || "").trim() === "Фильтры").click(); })()`,
  );
  await page.waitFor(
    `[...document.querySelectorAll("button")].some((b) => ["Активно", "active"].includes((b.textContent || "").trim()))`,
  );
  await page.evalJs(
    `(() => { [...document.querySelectorAll("button")].find((b) => ["Активно", "active"].includes((b.textContent || "").trim())).click(); })()`,
  );
  await page.waitFor(
    `location.hash.includes("facet.status=active") && !document.body?.textContent?.includes("Монолит")`,
  );
}

const READ_CARD_JS = `(() => {
  const lead = document.querySelector(".page-header-lead");
  const details = [...document.querySelectorAll("details")].find((d) => d.textContent.includes("Сведения о записи"));
  const urls = performance.getEntriesByType("resource").map((e) => e.name);
  const count = (op) => urls.filter((u) => u.includes("name=" + op)).length;
  return {
    leadText: lead.textContent || "", leadBottom: Math.round(lead.getBoundingClientRect().bottom), links: lead.querySelectorAll("a").length,
    tabs: [...document.querySelectorAll("main#workspace [role=tab]")].map((t) => (t.textContent || "").trim()),
    detailsOpen: Boolean(details?.hasAttribute("open")),
    graphCalls: { read: count("graph.read"), search: count("graph.search"), show: count("graph.show") },
    overflowPx: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
  };
})()`;

async function openCardAndVerify(page: CdpPage) {
  await page.evalJs(
    `(() => { [...document.querySelectorAll("button")].find((b) => (b.textContent || "").includes("Микроядро")).click(); })()`,
  );
  await page.waitFor(
    `[...document.querySelectorAll("a")].some((a) => (a.textContent || "").includes("Открыть полную карточку"))`,
  );
  await page.evalJs(
    `(() => { performance.clearResourceTimings(); [...document.querySelectorAll("a")].find((a) => (a.textContent || "").includes("Открыть полную карточку")).click(); })()`,
  );
  await page.waitFor(
    `Boolean(document.querySelector(".page-header-lead a[href^=\x27#collection/rule.list/\x27]")) && Boolean(document.querySelector(".page-header-lead a[href^=\x27#collection/directory.list/\x27]"))`,
  );
  const card = await page.evalJs<{
    leadText: string;
    leadBottom: number;
    links: number;
    tabs: string[];
    detailsOpen: boolean;
    graphCalls: Record<string, number>;
    overflowPx: number;
  }>(READ_CARD_JS);
  assert.equal(card.links, 2);
  assert.ok(card.leadText.includes("NOPE-999"));
  assert.equal(card.detailsOpen, false);
  assert.deepEqual(card.tabs, ["Обзор", "О типе"]);
  assert.deepEqual(card.graphCalls, { read: 1, search: 0, show: 0 });
  assert.equal(card.overflowPx, 0);
  return card.leadBottom;
}

void test(
  "browser regression: glossary board + status filter round-trip preserves view, filter, single tab, and reading card",
  { timeout: 60_000 },
  async () => {
    const server = await startMemoryWebServer();
    let page: CdpPage | undefined;
    try {
      await seedGlossary(server);
      page = await launchCdpPage();
      await page.setViewport(390, 844);
      await selectBoardAndActiveFilter(page, server.url);
      const savedHash = await page.evalJs<string>(`location.hash`);
      const leadBottom = await openCardAndVerify(page);
      assert.ok(leadBottom <= 450, `expected mobile lead on first screen, got ${String(leadBottom)}px`);
      await page.evalJs(
        `(() => { [...document.querySelectorAll("a")].find((a) => (a.textContent || "").trim() === "К списку").click(); })()`,
      );
      await page.waitFor(
        `location.hash.startsWith("#glossary") && Boolean(document.querySelector("[data-testid=glossary-view-menu]")) && document.body?.textContent?.includes("Микроядро") && !document.body?.textContent?.includes("Монолит")`,
      );
      const restored = await page.evalJs<{ hash: string; viewLabel: string; glossaryTabs: number }>(
        `(() => ({ hash: location.hash, viewLabel: (document.querySelector("[data-testid=glossary-view-menu]")?.textContent || "").trim(), glossaryTabs: [...document.querySelectorAll("[role=tab]")].filter((t) => (t.textContent || "").includes("Глоссарий")).length }))()`,
      );
      assert.equal(restored.hash, savedHash);
      assert.ok(restored.viewLabel.includes("Доска"), restored.viewLabel);
      assert.equal(restored.glossaryTabs, 1);
    } finally {
      try {
        await page?.close();
      } finally {
        await server.stop();
      }
    }
  },
);
