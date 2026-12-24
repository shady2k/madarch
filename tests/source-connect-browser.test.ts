import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

type MemoryServer = Awaited<ReturnType<typeof startMemoryWebServer>>;

const TYPE_TRIGGER = "main form button[aria-label^='Тип источника']";

async function measureTypeTrigger(page: CdpPage, url: string, width: number, height: number) {
  await page.setViewport(width, height);
  await page.navigate(`${url}/#sources/connect`);
  await page.waitFor(
    `document.querySelector(${JSON.stringify(TYPE_TRIGGER)})?.getAttribute("aria-label") === "Тип источника: Git-репозиторий"`,
  );
  await page.evalJs(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
  const metrics = await page.evalJs<{
    height: number;
    left: number;
    right: number;
    clientWidth: number;
    scrollWidth: number;
    ariaLabel: string;
    viewportOverflow: boolean;
  }>(`(() => {
    const trigger = document.querySelector(${JSON.stringify(TYPE_TRIGGER)});
    if (!trigger) throw new Error("missing source type trigger");
    const rect = trigger.getBoundingClientRect();
    const label = trigger.querySelector("span");
    return {
      height: Math.round(rect.height),
      left: rect.left,
      right: rect.right,
      clientWidth: label?.clientWidth ?? 0,
      scrollWidth: label?.scrollWidth ?? 0,
      ariaLabel: trigger.getAttribute("aria-label") ?? "",
      viewportOverflow: document.documentElement.scrollWidth > innerWidth + 1,
    };
  })()`);
  assert.equal(metrics.height, 32, `${String(width)}px: source type control stays 32px high`);
  assert.equal(metrics.viewportOverflow, false, `${String(width)}px: no horizontal overflow`);
  assert.ok(metrics.left >= 0 && metrics.right <= width + 1, `${String(width)}px: source type control fits viewport`);
  assert.equal(metrics.ariaLabel, "Тип источника: Git-репозиторий");
  assert.ok(
    metrics.scrollWidth <= metrics.clientWidth + 1,
    `${String(width)}px: selected source type is truncated (${String(metrics.scrollWidth)} > ${String(metrics.clientWidth)})`,
  );
}

async function openRuSources(page: CdpPage, server: MemoryServer): Promise<void> {
  await page.navigate(server.url);
  await page.waitFor(`location.origin === ${JSON.stringify(server.url)}`);
  await page.evalJs('localStorage.setItem("madarch.language", "ru")');
}

void test(
  "source connect keeps the selected source type complete on desktop and mobile",
  { timeout: 90_000 },
  async () => {
    const server = await startMemoryWebServer();
    const page = await launchCdpPage();
    try {
      await server.invoke("workspace.create", {
        name: "Source Connect Test",
        template: "product-management",
        contentLanguage: "ru",
      });
      await openRuSources(page, server);
      await measureTypeTrigger(page, server.url, 1440, 900);
      await measureTypeTrigger(page, server.url, 390, 844);
    } finally {
      await page.close();
      await server.stop();
    }
  },
);
