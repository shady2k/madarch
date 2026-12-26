import assert from "node:assert/strict";
import { test } from "bun:test";
import type { UiModule } from "../packages/contracts/ui/src/index.ts";
import { createThemeCssProvider } from "../plugins/interface/web/src/theme-assets.ts";
import { launchCdpPage } from "./ui-browser-cdp.test.ts";

const themePath = "plugins/ui/theme-default/src/styles";
const fixturePath = "tests/fixtures/plugin-directory/browser.tsx";

async function startFixture() {
  const styles = ["index.css", "fonts.css", "tokens.css", "charts.css"];
  const [css, ...partials] = await Promise.all(styles.map((file) => Bun.file(`${themePath}/${file}`).text()));
  if (!css) throw new Error("Missing UI Kit theme");
  const theme: UiModule = {
    slot: "theme",
    version: "1.0.0",
    themeId: "fixture",
    css,
    stylesheets: Object.fromEntries(partials.map((text, idx) => [`./${styles[idx + 1] ?? ""}`, text])),
  };
  const bundle = await Bun.build({ entrypoints: [fixturePath], target: "browser" });
  const js = bundle.outputs[0];
  assert.ok(bundle.success && js, bundle.logs.map((log) => log.message).join("\n"));
  const themeCss = await createThemeCssProvider(
    () => [theme],
    async () => [await js.text()],
  )();
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: {
      "/": new Response(
        '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"><script type="module" src="/fixture.js"></script><body></body>',
        { headers: { "Content-Type": "text/html" } },
      ),
      "/style.css": new Response(themeCss),
      "/fixture.js": new Response(js, { headers: { "Content-Type": "application/javascript" } }),
    },
  });
}

const records = "document.querySelector('a[href=\"#records\"]')";
const about = "document.querySelector('a[href=\"#about\"]')";
const toggle = 'document.querySelector(\'[role="switch"][aria-label="Sample type"]\')';

type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number };
type RowGeometry = {
  toggle: Box;
  details: Box;
  confirmation: Box | null;
  buttonBoxes: Box[];
  lineOverlap: boolean;
  buttonOverlap: boolean;
};

const geometryExpr = `(row, details) => {
  const box = (el) => {
    const b = el.getBoundingClientRect();
    return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
  };
  const overlap = (a, b) =>
    a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
  const lineRects = [...details.querySelectorAll('*')].flatMap((el) =>
    [...el.childNodes]
      .filter((node) => node.nodeType === 3 && node.textContent?.trim())
      .flatMap((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return [...range.getClientRects()].map((rect) => ({
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        }));
      }),
  );
  const buttons = [...row.querySelectorAll('button')].filter((el) =>
    ['Disable', 'Cancel'].includes(el.textContent?.trim() ?? ''),
  );
  const confirmation = buttons[0]?.closest('.flex-wrap');
  const buttonBoxes = buttons.map(box);
  return {
    toggle: box(row.querySelector('[role="switch"]')),
    details: box(details),
    confirmation: confirmation ? box(confirmation) : null,
    buttonBoxes,
    lineOverlap: lineRects.some((a, i) => lineRects.slice(i + 1).some((b) => overlap(a, b))),
    buttonOverlap: buttonBoxes.some((a, i) => buttonBoxes.slice(i + 1).some((b) => overlap(a, b))),
  };
}`;

async function readRowGeometry(page: Awaited<ReturnType<typeof launchCdpPage>>, label: string): Promise<RowGeometry> {
  return page.evalJs<RowGeometry>(`(() => {
    const geometry = ${geometryExpr};
    const toggle = document.querySelector('[role="switch"][aria-label="${label}"]');
    const row = toggle?.closest("li");
    const describedBy = toggle?.getAttribute("aria-describedby");
    const details = describedBy ? document.getElementById(describedBy) : null;
    if (!row || !details) throw new Error("Switch details are missing for ${label}");
    return geometry(row, details);
  })()`);
}

function assertDetailsLayout(width: number, label: string, geometry: RowGeometry, withConfirmation: boolean) {
  assert.ok(
    geometry.details.width >= 200,
    `${String(width)}px ${label}: details width ${String(geometry.details.width)}px`,
  );
  assert.ok(geometry.details.top >= geometry.toggle.bottom - 1, `${String(width)}px ${label}: details below toggle`);
  assert.equal(geometry.lineOverlap, false, `${String(width)}px ${label}: details text lines overlap`);
  if (!withConfirmation) return;
  const confirmation = geometry.confirmation;
  assert.ok(confirmation, `${String(width)}px ${label}: confirmation is missing`);
  assert.ok(
    confirmation.width >= 200,
    `${String(width)}px ${label}: confirmation width ${String(confirmation.width)}px`,
  );
  assert.ok(confirmation.top >= geometry.details.bottom - 1, `${String(width)}px ${label}: confirmation below details`);
  assert.equal(geometry.buttonBoxes.length, 2, `${String(width)}px ${label}: confirmation buttons`);
  assert.equal(geometry.buttonOverlap, false, `${String(width)}px ${label}: confirmation buttons overlap`);
}

async function verifyBlockedDetails(page: Awaited<ReturnType<typeof launchCdpPage>>, width: number) {
  const geometry = await readRowGeometry(page, "Blocked plugin");
  assertDetailsLayout(width, "blocked plugin", geometry, false);
  assert.equal(
    await page.evalJs(
      `document.querySelector('[role="switch"][aria-label="Blocked plugin"]').closest("li").textContent.includes("Diagram")`,
    ),
    true,
  );
}

async function verifySwitch(page: Awaited<ReturnType<typeof launchCdpPage>>, width: number) {
  const point = await page.evalJs<{ x: number; y: number }>(`(() => {
    const { x, y, width, height } = (${toggle}).getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  })()`);
  await page.clickPoint(point.x, point.y);
  await page.waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent === 'Disable')`);
  assertDetailsLayout(width, "open confirmation", await readRowGeometry(page, "Sample type"), true);
  await page.evalJs(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Disable').click()`);
  await page.waitFor(`(${toggle}).getAttribute('aria-busy') === 'true'`);
}

for (const width of [1280, 1440, 390]) {
  test(`directory fits ${String(width)}px and keeps navigation, switch and row details separate`, async () => {
    const fixture = await startFixture();
    try {
      const page = await launchCdpPage();
      try {
        await page.setViewport(width, 850);
        await page.navigate(fixture.url.href);
        await page.waitFor(`Boolean(${toggle})`);
        assert.equal(await page.evalJs("innerWidth"), width);
        assert.equal(await page.evalJs("document.documentElement.scrollWidth <= innerWidth"), true);
        assert.equal(
          await page.evalJs(`getComputedStyle((${records}).closest('li')).gridTemplateColumns.split(' ').length`),
          width > 700 ? 6 : 3,
        );
        assert.equal(
          await page.evalJs(`(() => {
            const row = (${records}).closest('li');
            const switchRect = row.querySelector('[role="switch"]').getBoundingClientRect();
            const chevronRect = row.querySelector('[data-testid="plugin-row-chevron"]').getBoundingClientRect();
            return chevronRect.left >= switchRect.right;
          })()`),
          true,
        );
        await verifyBlockedDetails(page, width);
        await page.evalJs(`(${records}).click()`);
        assert.equal(await page.evalJs("location.hash"), "#records");
        await page.evalJs(`(${about}).click()`);
        assert.equal(await page.evalJs("location.hash"), "#about");
        await verifySwitch(page, width);
      } finally {
        await page.close();
      }
    } finally {
      await fixture.stop(true);
    }
  }, 15_000);
}
