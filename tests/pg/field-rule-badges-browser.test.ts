import { browserWorkspaceCalls, browserWorkspaceOps } from "../../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startBrowserServer, type CdpPage } from "../ui-browser-cdp.test.ts";
import { PG_URL } from "./pg-helpers.ts";

const rule = "Варианты: Черновик, Действует, Выведено из действия";

async function overflowingBadges(page: CdpPage, theme: "light" | "dark"): Promise<string[]> {
  return page.evalJs<string[]>(`(async () => {
    document.documentElement.dataset.theme = ${JSON.stringify(theme)};
    await document.fonts.ready;
    const badges = [...document.querySelectorAll('[data-testid=catalog-fields] .ui-badge')]
      .filter((badge) => badge.getClientRects().length);
    const sample = badges.find((badge) => badge.textContent === ${JSON.stringify(rule)});
    if (!sample) throw new Error("Localized rule badge is missing from the visible layout");
    sample.scrollIntoView({ block: "center" });
    return badges.filter((badge) => {
      const container = badge.closest("[role=cell], li").getBoundingClientRect();
      const bounds = badge.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(badge);
      const text = range.getBoundingClientRect();
      return bounds.left < container.left - 1 || bounds.right > container.right + 1 ||
        text.left < bounds.left - 1 || text.right > bounds.right + 1;
    }).map((badge) => badge.textContent);
  })()`);
}

void test(
  "Russian field rule badges fit their table cells and mobile cards in both themes",
  { timeout: 90_000 },
  async () => {
    const server = await startBrowserServer(PG_URL, undefined, process.env.MADARCH_BROWSER_BINARY);
    const page = await launchCdpPage();
    try {
      await browserWorkspaceCalls(server)(browserWorkspaceOps.create, {
        name: "Field rules",
        template: "product-management",
        contentLanguage: "ru",
      });
      await page.navigate(`${server.url}/health`);
      const login = await page.evalJs<number>(
        `fetch('/api/auth/local', {method:'POST', headers:{'content-type':'application/json'}, body:'{}'}).then(r=>r.status)`,
      );
      assert.equal(login, 204);
      await page.evalJs('localStorage.setItem("madarch.language", "ru")');
      await page.navigate(`${server.url}/?ui=ru#catalog?type=requirement.list`);
      await page.waitFor(
        `document.querySelector('[data-testid=catalog-fields]')?.textContent?.includes(${JSON.stringify(rule)})`,
        50_000,
      );

      await verifyLayouts(page);
    } finally {
      await page.close();
      await server.stop();
    }
  },
);

async function verifyLayouts(page: CdpPage): Promise<void> {
  const failures: string[] = [];
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await page.setViewport(width, height);
    for (const theme of ["light", "dark"] as const) {
      const overflow = await overflowingBadges(page, theme);
      failures.push(...overflow.map((label) => `${String(width)}×${String(height)} ${theme}: ${label}`));
      await capture(page, width, theme);
    }
  }
  assert.deepEqual(failures, []);
}

async function capture(page: CdpPage, width: number, theme: string): Promise<void> {
  const screenshots = process.env.MADARCH_BROWSER_SCREENSHOTS;
  if (screenshots) await page.screenshot(`${screenshots}/fields-${String(width)}-${theme}.png`);
}
