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
type ButtonGeometry = { label: string; box: Box };
type RowGeometry = {
  rootDisplay: string;
  toggleColumn: string;
  panelRow: string;
  panelVariant: string;
  rowWidth: number;
  toggle: Box;
  panel: Box;
  panelBelowToggle: boolean;
  buttons: ButtonGeometry[];
  lineOverlap: boolean;
  buttonOverlap: boolean;
  actionRight: number;
  actionCenterOffset: number;
  lockIcon: boolean;
  infoIcon: boolean;
  hint: boolean;
  badgeCount: number;
  badgesWrapped: boolean;
  badgesInsidePanel: boolean;
  badgeTokens: boolean;
};

const geometryExpr = `(row) => {
  const box = (el) => {
    const b = el.getBoundingClientRect();
    return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height };
  };
  const overlap = (a, b) =>
    a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
  const root = row.querySelector('[data-state]');
  const toggle = row.querySelector('[role="switch"]');
  const describedBy = toggle?.getAttribute('aria-describedby');
  const panel = describedBy ? document.getElementById(describedBy) : null;
  if (!root || !toggle || !panel) throw new Error('Switch panel is missing');
  const lineRects = [...panel.querySelectorAll('*')].flatMap((el) =>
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
  const buttons = [...panel.querySelectorAll('button')].map((el) => ({
    label: el.textContent?.trim() ?? '',
    box: box(el),
  }));
  const buttonBoxes = buttons.map((button) => button.box);
  const action = panel.querySelector('.ui-plugin-switch-actions');
  const actionRect = action ? action.getBoundingClientRect() : null;
  const panelBox = box(panel);
  const badges = [...panel.querySelectorAll('.ui-badge')];
  const badgeBoxes = badges.map((badge) => box(badge));
  const probe = document.createElement('span');
  probe.style.cssText = 'color: var(--text); background-color: var(--surface-card); border-color: var(--border-strong)';
  panel.append(probe);
  const probeStyle = getComputedStyle(probe);
  const badgeTokens =
    badges.length > 0 &&
    badges.every((badge) => {
      const style = getComputedStyle(badge);
      return (
        style.backgroundColor === probeStyle.backgroundColor &&
        style.color === probeStyle.color &&
        style.borderTopColor === probeStyle.borderTopColor
      );
    });
  probe.remove();
  const inside = (inner, outer) =>
    inner.left >= outer.left - 1 &&
    inner.right <= outer.right + 1 &&
    inner.top >= outer.top - 1 &&
    inner.bottom <= outer.bottom + 1;
  return {
    rootDisplay: getComputedStyle(root).display,
    toggleColumn: getComputedStyle(toggle).gridColumnStart,
    panelRow: getComputedStyle(panel).gridRowStart,
    panelVariant: panel.dataset.variant ?? '',
    rowWidth: box(row).width,
    toggle: box(toggle),
    panel: box(panel),
    panelBelowToggle: box(panel).top >= box(toggle).bottom - 1,
    buttons,
    lineOverlap: lineRects.some((a, i) => lineRects.slice(i + 1).some((b) => overlap(a, b))),
    buttonOverlap: buttonBoxes.some((a, i) => buttonBoxes.slice(i + 1).some((b) => overlap(a, b))),
    actionRight: actionRect ? actionRect.right : 0,
    actionCenterOffset: actionRect ? Math.abs(actionRect.top + actionRect.height / 2 - (panelBox.top + panelBox.height / 2)) : 999,
    lockIcon: Boolean(panel.querySelector('[data-icon="lock"]')),
    infoIcon: Boolean(panel.querySelector('[data-icon="info"]')),
    hint: (panel.textContent ?? '').includes('Disable the dependent plugins first.'),
    badgeCount: badges.length,
    badgesWrapped: badges.length > 0 && badges.every((badge) => badge.getAttribute('data-wrap') === 'true'),
    badgesInsidePanel: badgeBoxes.every((badgeBox) => inside(badgeBox, panelBox)),
    badgeTokens,
  };
}`;

async function readRowGeometry(page: Awaited<ReturnType<typeof launchCdpPage>>, label: string): Promise<RowGeometry> {
  return page.evalJs<RowGeometry>(`(() => {
    const geometry = ${geometryExpr};
    const toggle = document.querySelector('[role="switch"][aria-label="${label}"]');
    const row = toggle?.closest("li");
    if (!row) throw new Error("Row is missing for ${label}");
    return geometry(row);
  })()`);
}

function byLabel(geometry: RowGeometry, label: string): Box {
  const button = geometry.buttons.find((entry) => entry.label === label);
  assert.ok(button, `missing button ${label}`);
  return button.box;
}

function assertTrailingColumn(width: number, geometry: RowGeometry, mobileRow: string): void {
  assert.equal(geometry.rootDisplay, "contents", `${String(width)}px: switch root is flattened`);
  assert.equal(geometry.toggleColumn, width > 740 ? "5" : "2", `${String(width)}px: switch grid column`);
  assert.equal(geometry.panelRow, width > 740 ? "2" : mobileRow, `${String(width)}px: panel grid row`);
  assert.equal(geometry.panelBelowToggle, true, `${String(width)}px: panel sits below toggle`);
  assert.ok(geometry.panel.width >= 200, `${String(width)}px: panel width`);
  assert.ok(geometry.panel.width >= geometry.rowWidth - 2, `${String(width)}px: panel spans the row`);
  assert.equal(geometry.lineOverlap, false, `${String(width)}px: panel text lines overlap`);
}

function assertBlockedGeometry(width: number, geometry: RowGeometry): void {
  assertTrailingColumn(width, geometry, "4");
  assert.equal(geometry.panelVariant, "blocked");
  assert.equal(geometry.lockIcon, true, `${String(width)}px: blocked panel lock icon`);
  assert.equal(geometry.hint, true, `${String(width)}px: blocked panel hint`);
  assert.ok(geometry.badgeCount >= 2, `${String(width)}px: blocked dependency chips use ui.badge`);
  assert.equal(geometry.badgesWrapped, true, `${String(width)}px: dependency badges wrap`);
  assert.equal(geometry.badgesInsidePanel, true, `${String(width)}px: dependency badges stay inside panel`);
  assert.equal(
    geometry.badgeTokens,
    true,
    `${String(width)}px: dependency badges use card, ink and strong border tokens`,
  );
}

function assertConfirmationGeometry(width: number, geometry: RowGeometry): void {
  assertTrailingColumn(width, geometry, "4");
  assert.equal(geometry.panelVariant, "confirmation");
  assert.equal(geometry.infoIcon, true, `${String(width)}px: confirmation info icon`);
  assert.equal(geometry.buttons.length, 2, `${String(width)}px: confirmation buttons`);
  assert.equal(geometry.buttonOverlap, false, `${String(width)}px: confirmation buttons overlap`);
  const cancel = byLabel(geometry, "Cancel");
  const disable = byLabel(geometry, "Disable");
  if (width > 740) {
    assert.ok(Math.abs(cancel.top - disable.top) <= 1, `${String(width)}px: desktop buttons share a row`);
    assert.ok(cancel.right <= disable.left, `${String(width)}px: cancel precedes disable`);
    assert.ok(
      cancel.left > geometry.panel.left + geometry.panel.width / 2,
      `${String(width)}px: actions sit right of content`,
    );
    assert.ok(geometry.actionCenterOffset <= 2, `${String(width)}px: actions vertically center in panel`);
    assert.ok(geometry.panel.right - geometry.actionRight <= 20, `${String(width)}px: actions align right`);
  } else {
    assert.ok(disable.bottom <= cancel.top + 1, `${String(width)}px: disable sits above cancel`);
    assert.ok(disable.height >= 43.5 && cancel.height >= 43.5, `${String(width)}px: 44px action height`);
    assert.ok(disable.width >= geometry.panel.width - 32, `${String(width)}px: actions fill the panel`);
  }
}

async function verifyBlockedDetails(page: Awaited<ReturnType<typeof launchCdpPage>>, width: number) {
  const geometry = await readRowGeometry(page, "Blocked plugin");
  assertBlockedGeometry(width, geometry);
  assert.equal(
    await page.evalJs(
      `document.querySelector('[role="switch"][aria-label="Blocked plugin"]').closest("li").textContent.includes("Diagram")`,
    ),
    true,
  );
  await page.evalJs(`document.querySelector('[role="switch"][aria-label="Warning plugin"]').click()`);
  await page.waitFor(`Boolean(document.querySelector('.ui-plugin-switch-actions'))`);
  const warning = await readRowGeometry(page, "Warning plugin");
  assertTrailingColumn(width, warning, "3");
  assert.equal(warning.panelVariant, "confirmation");
  assert.ok(warning.badgeCount >= 2, `${String(width)}px: warning chips use ui.badge`);
  assert.equal(warning.badgesWrapped, true, `${String(width)}px: warning badges wrap`);
  assert.equal(warning.badgesInsidePanel, true, `${String(width)}px: warning badges stay inside panel`);
  assert.equal(warning.badgeTokens, true, `${String(width)}px: warning badges use card, ink and strong border tokens`);
  await page.evalJs(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click()`);
}

async function verifySwitch(page: Awaited<ReturnType<typeof launchCdpPage>>, width: number) {
  const point = await page.evalJs<{ x: number; y: number }>(`(() => {
    const { x, y, width, height } = (${toggle}).getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  })()`);
  await page.clickPoint(point.x, point.y);
  await page.waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent === 'Disable')`);
  assertConfirmationGeometry(width, await readRowGeometry(page, "Sample type"));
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
          width > 740 ? 6 : 3,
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
