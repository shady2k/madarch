import assert from "node:assert/strict";
import { test } from "node:test";
import { PG_URL } from "./pg-helpers.ts";
import { launchCdpPage, startBrowserServer, type CdpPage } from "../ui-browser-cdp.test.ts";

async function seedAdr0008(server: Awaited<ReturnType<typeof startBrowserServer>>): Promise<void> {
  await server.invoke("workspace.create", {
    name: "ADR sentence test",
    template: "product-management",
    contentLanguage: "ru",
    plugins: ["adr"],
  });
  await server.invoke("adr.create", {
    id: "adr-0008",
    requestId: "adr-0008",
    identifier: "ADR-0008",
    title: "Клиентская инспекция предложений и опоры в карточке",
    status: "accepted",
    context:
      "В текущей версии текст карточки нажимается целиком как один блок. Это мешает проверять отдельные утверждения и их источники. Каждое предложение должно открывать инспектор опоры.",
    decision:
      "Рендерер Markdown разбивает абзацы и пункты списков на отдельные интерактивные фрагменты. Клик по предложению выделяет его и открывает правый инспектор.",
    consequences:
      "- Пользователь проверяет конкретное предложение.\n- Ссылки и выделение текста продолжают работать.",
    fillMode: "deterministic",
    evidence: {
      source: "repo",
      path: "docs/adr/ADR-0008.md",
      lineStart: 1,
      lineEnd: 42,
      commitSha: "b3b8ac564",
      digest: "a".repeat(64),
      verifiedAt: "2026-12-29T00:00:00.000Z",
    },
  });
}

async function applyRu(page: CdpPage, url: string): Promise<void> {
  await page.navigate(url);
  await page.waitFor(`location.origin === ${JSON.stringify(url)}`);
  await page.evalJs(`localStorage.setItem("madarch.language", "ru"); true;`);
}

async function loginIfPrompted(page: CdpPage): Promise<void> {
  await page.waitFor(`Boolean(document.querySelector('[data-testid="owner-login"] button'))`, 10_000).catch(() => {});
  const hasLogin = await page.evalJs<boolean>(`Boolean(document.querySelector('[data-testid="owner-login"] button'))`);
  if (!hasLogin) return;
  await page.evalJs(`document.querySelector('[data-testid="owner-login"] button')?.click()`);
  await page.waitFor(`!document.querySelector('[data-testid="owner-login"]')`, 10_000);
}

async function ensureDark(page: CdpPage): Promise<void> {
  const isDark = await page.evalJs<boolean>(
    `document.documentElement.dataset.theme === "dark" || document.documentElement.classList.contains("dark")`,
  );
  if (!isDark) {
    await page.evalJs(`document.querySelector('[data-testid="theme-toggle"]')?.click()`);
    await page.waitFor(`document.documentElement.dataset.theme === "dark"`, 5_000);
  }
}

async function clickSecondSentence(page: CdpPage): Promise<string> {
  await page.waitFor(`document.querySelectorAll('[data-body-item="context"] [data-fragment-id]').length >= 3`);
  const info = await page.evalJs<{ x: number; y: number; text: string }>(`(() => {
    const el = document.querySelector('[data-body-item="context"] [data-fragment-id="s-1"]');
    el.scrollIntoView({ block: "center" });
    const rects = el.getClientRects();
    const r = rects[0] ?? el.getBoundingClientRect();
    return { x: r.x + Math.min(20, r.width / 2), y: r.y + r.height / 2, text: el.textContent.trim() };
  })()`);
  await page.clickPoint(info.x, info.y);
  await page.waitFor(`document.querySelector('[data-region="fragment-inspector"]')?.textContent?.includes("docs/adr/ADR-0008.md:1–42")`, 8_000);
  return info.text;
}

void test(
  "ADR-0008 sentence and list-item clicks open FragmentInspector with file evidence",
  { timeout: 90_000 },
  async () => {
    const server = await startBrowserServer(PG_URL);
    const page = await launchCdpPage();
    try {
      await seedAdr0008(server);
      await page.setViewport(1440, 900);
      await applyRu(page, server.url);
      await page.navigate(`${server.url}/#object/doc.adr/adr-0008`);
      await loginIfPrompted(page);
      await page.navigate(`${server.url}/#object/doc.adr/adr-0008`);
      await page.waitFor(`document.querySelectorAll('[data-fragment-id]').length >= 5`, 15_000);
      await ensureDark(page);

      const listCount = await page.evalJs<number>(
        `document.querySelectorAll('[data-body-item="consequences"] li [data-fragment-id]').length`,
      );
      assert.ok(listCount >= 2, `Expected >=2 clickable list items, got ${String(listCount)}`);

      const clickedText = await clickSecondSentence(page);
      const desktopState = await page.evalJs<{ active: string | null; textContent: string; overflow: boolean }>(
        `(() => {
          const el = document.querySelector('[data-body-item="context"] [data-fragment-id="s-1"]');
          const inspector = document.querySelector('[data-region="fragment-inspector"]');
          return {
            active: el?.getAttribute("data-current") ?? null,
            textContent: inspector?.textContent ?? "",
            overflow: document.documentElement.scrollWidth > innerWidth,
          };
        })()`,
      );
      assert.equal(desktopState.active, "fragment");
      assert.ok(desktopState.textContent.includes(clickedText), "Inspector must show clicked sentence");
      assert.ok(desktopState.textContent.includes("docs/adr/ADR-0008.md:1–42"), "Inspector must show file evidence");
      assert.equal(desktopState.overflow, false);
      await page.screenshot("/tmp/alx-5722-adr-1440-dark.png");

      await page.setViewport(390, 844);
      await page.waitFor(`Boolean(document.querySelector('[data-region="fragment-inspector"]'))`);
      const mobileOverflow = await page.evalJs<boolean>(`document.documentElement.scrollWidth > innerWidth`);
      assert.equal(mobileOverflow, false);
      await page.evalJs(`document.querySelector('[data-region="fragment-inspector"]')?.scrollIntoView({ block: "start" })`);
      await page.screenshot("/tmp/alx-5722-adr-390-dark.png");
    } finally {
      await page.close();
      await server.stop();
    }
  },
);
