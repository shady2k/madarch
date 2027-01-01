import { browserWorkspaceCalls, browserWorkspaceOps } from "../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

const panel = '[data-testid="component-inspector"]';
const exists = `Boolean(document.querySelector(${JSON.stringify(panel)}))`;
const key = (key: string, init: KeyboardEventInit = {}) =>
  `window.dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ key, ...init })}))`;
const toggle = key("I", { code: "KeyI", altKey: true, shiftKey: true });
const button = (label: string, scope = "body") =>
  `[...document.querySelectorAll(${JSON.stringify(`${scope} button`)} )].find(el => el.textContent.trim() === ${JSON.stringify(label)})`;

interface HoverTarget {
  readonly x: number;
  readonly y: number;
  readonly id: string;
}

async function findHoverTarget(page: CdpPage): Promise<HoverTarget> {
  const target = await page.evalJs<HoverTarget | null>(`(() => {
    const inPanel = (el) => Boolean(el.closest('[data-testid="component-inspector"]'));
    const markers = [...document.querySelectorAll('[data-ui-inspect]')].filter((el) => !inPanel(el));
    const leaf = markers.filter((el) => !markers.some((other) => other !== el && el.contains(other)));
    const counts = new Map();
    for (const marker of markers) {
      const id = marker.getAttribute('data-ui-inspect') ?? '';
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    for (const marker of leaf) {
      const id = marker.getAttribute('data-ui-inspect') ?? '';
      if (!id || counts.get(id) !== 1) continue;
      for (const el of [marker, ...marker.querySelectorAll('*')]) {
        const rect = el.getBoundingClientRect();
        if (rect.width < 12 || rect.height < 12) continue;
        const x = Math.round(rect.left + rect.width / 2);
        const y = Math.round(rect.top + rect.height / 2);
        if (x < 12 || y < 12 || x > innerWidth - 12 || y > innerHeight - 12) continue;
        const hit = document.elementFromPoint(x, y);
        if (!hit || inPanel(hit) || hit.closest('[data-ui-inspect]') !== marker) continue;
        return { x, y, id };
      }
    }
    return null;
  })()`);
  assert.ok(target, "expected a visible leaf component to inspect");
  return target;
}

async function hoverAndPick(page: CdpPage) {
  const target = await findHoverTarget(page);
  const point = { clientX: target.x, clientY: target.y };
  await page.evalJs(
    `document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', ...${JSON.stringify(point)} }))`,
  );
  const labelText = `document.querySelector('[data-testid="component-inspector-label"]')?.textContent ?? ''`;
  await page.waitFor(`${labelText}.includes(${JSON.stringify(target.id)})`);
  assert.match(await page.evalJs<string>(labelText), / · .* px$/);
  await page.evalJs(
    `document.elementFromPoint(${String(target.x)}, ${String(target.y)}).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...${JSON.stringify(point)} }))`,
  );
  await page.waitFor(
    `document.querySelector('[data-testid="component-inspector"] h3')?.textContent?.trim() === ${JSON.stringify(target.id)}`,
  );
}

interface RectBox {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

async function checkOverlay(page: CdpPage) {
  const overlay = await page.evalJs<{
    readonly viewportWidth: number;
    readonly viewportHeight: number;
    readonly svgWidth: number;
    readonly svgHeight: number;
    readonly zIndex: number;
  }>(`(() => {
    const svg = document.querySelector('[data-testid="component-inspector"] svg');
    const rect = svg.getBoundingClientRect();
    return {
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
      svgWidth: rect.width,
      svgHeight: rect.height,
      zIndex: Number(getComputedStyle(svg).zIndex),
    };
  })()`);
  assert.equal(overlay.svgWidth, overlay.viewportWidth);
  assert.equal(overlay.svgHeight, overlay.viewportHeight);
  assert.equal(overlay.zIndex, 69);
}

async function checkMetaLine(page: CdpPage) {
  const meta = await page.evalJs<{
    readonly fontSize: string;
    readonly lineCount: number;
    readonly lineWidth: number;
    readonly contentWidth: number;
  }>(`(() => {
    const pre = document.querySelector('[data-testid="component-inspector"] pre');
    const text = pre.firstChild;
    const raw = text.textContent ?? '';
    const newline = raw.indexOf('\\n');
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, newline > 0 ? newline : raw.length);
    const style = getComputedStyle(pre);
    return {
      fontSize: style.fontSize,
      lineCount: range.getClientRects().length,
      lineWidth: range.getBoundingClientRect().width,
      contentWidth:
        pre.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
    };
  })()`);
  assert.equal(meta.fontSize, "12px");
  assert.equal(meta.lineCount, 1);
  assert.ok(meta.lineWidth <= meta.contentWidth + 0.5, "discussion meta line must fit without wrapping");
}

async function checkTreeScroll(page: CdpPage) {
  await page.setViewport(1440, 600);
  await page.evalJs(
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`,
  );
  const before = await page.evalJs<{ readonly found: boolean; readonly scrollTop: number }>(`(() => {
    const section = document.querySelector('[data-testid="component-inspector-columns"] > section ul');
    const box = section.getBoundingClientRect();
    const rows = [...section.querySelectorAll('li button')];
    const row = rows.find((candidate) => candidate.getBoundingClientRect().bottom > box.bottom + 1);
    if (!row) return { found: false, scrollTop: section.scrollTop };
    const scrollTop = section.scrollTop;
    row.click();
    return { found: true, scrollTop };
  })()`);
  assert.ok(before.found, "expected a tree row below the visible tree viewport");
  await page.waitFor(`(() => {
    const section = document.querySelector('[data-testid="component-inspector-columns"] > section ul');
    const active = section.querySelector('[aria-current="true"]');
    if (!active) return false;
    const box = section.getBoundingClientRect();
    const rect = active.getBoundingClientRect();
    return rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1;
  })()`);
  assert.ok(
    (await page.evalJs<number>(
      `document.querySelector('[data-testid="component-inspector-columns"] > section ul').scrollTop`,
    )) > before.scrollTop,
  );
}

async function checkMobileHeader(page: CdpPage) {
  const layout = await page.evalJs<{
    readonly hintDisplay: string;
    readonly headerHeight: number;
    readonly title: RectBox;
    readonly exit: RectBox;
    readonly outlines: RectBox;
    readonly collapse: RectBox;
  }>(`(() => {
    const header = document.querySelector('[data-testid="component-inspector-panel"] header');
    const rect = (el) => {
      const box = el.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
    };
    const button = (text) => [...header.querySelectorAll('button')].find((el) => el.textContent.trim() === text);
    const hint = [...header.querySelectorAll('p')][1];
    return {
      hintDisplay: getComputedStyle(hint).display,
      headerHeight: header.getBoundingClientRect().height,
      title: rect(header.children[0]),
      exit: rect(button("Exit")),
      outlines: rect(button("All outlines")),
      collapse: rect(button("Collapse")),
    };
  })()`);
  assert.equal(layout.hintDisplay, "none");
  assert.ok(layout.headerHeight < 100, "mobile header must fit two compact rows");
  assert.ok(Math.abs(layout.exit.top - layout.title.top) <= 2, "Exit stays on the title row");
  assert.ok(layout.outlines.top >= layout.title.bottom + 4, "action buttons move to the second row");
  assert.ok(Math.abs(layout.collapse.top - layout.outlines.top) <= 2, "second-row buttons stay aligned");
  assert.ok(layout.collapse.left - layout.outlines.right >= 7.5, "mobile action buttons keep an 8px gap");
}

async function checkActiveTabSpacing(page: CdpPage) {
  const spacing = await page.evalJs<{
    readonly tabBottom: number;
    readonly headingTop: number;
    readonly paddingTop: string;
  }>(
    `(() => {
      const panel = document.querySelector('[data-testid="component-inspector"]');
      const tabs = panel.querySelector('[role="tablist"]');
      const sections = [...panel.querySelectorAll('[data-testid="component-inspector-columns"] > section')];
      const active = sections.find((section) => getComputedStyle(section).display !== 'none');
      const heading = active.querySelector('h2');
      return {
        tabBottom: tabs.getBoundingClientRect().bottom,
        headingTop: heading.getBoundingClientRect().top,
        paddingTop: getComputedStyle(active).paddingTop,
      };
    })()`,
  );
  assert.equal(spacing.paddingTop, "12px");
  assert.ok(spacing.headingTop - spacing.tabBottom >= 11.5 && spacing.headingTop - spacing.tabBottom <= 12.5);
}

async function desktop(page: CdpPage, url: string) {
  await page.setViewport(1440, 850);
  await page.navigate(url);
  await page.waitFor("Boolean(document.querySelector('[data-ui-inspect]'))");
  await page.evalJs(toggle);
  await page.waitFor(exists);
  await hoverAndPick(page);
  assert.equal(
    await page.evalJs(
      `getComputedStyle(document.querySelector('[data-testid="component-inspector-columns"]')).gridTemplateColumns.split(' ').length`,
    ),
    3,
  );
  assert.equal(
    await page.evalJs(`(() => {
      const panel = document.querySelector('[data-testid="component-inspector-panel"]');
      const bounds = panel.getBoundingClientRect();
      const search = panel.querySelector('input[type="search"]');
      const copy = document.querySelector('[data-testid="component-inspector-columns"] > section:last-child button');
      return search.getBoundingClientRect().top >= bounds.top && copy.getBoundingClientRect().bottom <= bounds.bottom;
    })()`),
    true,
  );
  await checkOverlay(page);
  const copy = await page.evalJs<string>(`document.querySelector('${panel} pre').textContent`);
  assert.match(copy, /madarch · .* · 1440 × 850/);
  assert.match(copy, /Path: ui\./);
  assert.doesNotMatch(copy, /Private record text 5489/);
  await checkMetaLine(page);
  await checkTreeScroll(page);
  await page.evalJs(`(${button("All outlines", panel)}).click()`);
  await page.waitFor(`document.querySelectorAll('[data-testid="component-inspector-outline"]').length > 1`);
  await page.evalJs(key("Escape"));
  await page.waitFor(`!${exists}`);
  await page.evalJs(toggle);
  await page.waitFor(exists);
  await page.evalJs(toggle);
  await page.waitFor(`!${exists}`);
}

async function mobile(page: CdpPage) {
  await page.setViewport(390, 850);
  await page.evalJs(key("k", { ctrlKey: true }));
  await page.waitFor(`Boolean(${button("Component inspector")})`);
  await page.evalJs(`(${button("Component inspector")}).click()`);
  await page.waitFor(exists);
  const mobileLabel = await page.evalJs<string>(
    `document.querySelector('[data-testid="component-inspector-label"]')?.textContent ?? ''`,
  );
  assert.ok(mobileLabel);
  assert.doesNotMatch(mobileLabel, / · /);
  assert.equal(
    await page.evalJs(
      `getComputedStyle(document.querySelector('[data-testid="component-inspector-columns"]')).gridTemplateColumns.split(' ').length`,
    ),
    1,
  );
  await checkMobileHeader(page);
  await checkActiveTabSpacing(page);
  await page.evalJs(`document.querySelector('${panel} [data-tab-id="description"]').click()`);
  await page.waitFor(`document.querySelector('${panel} pre').getBoundingClientRect().width > 0`);
  await checkActiveTabSpacing(page);
  await page.evalJs(`(${button("Exit", panel)}).click()`);
  await page.waitFor(`!${exists}`);
}

void test(
  "optional UI Kit inspector supports desktop, mobile and private discussion cards",
  { timeout: 90_000 },
  async () => {
    const server = await startMemoryWebServer();
    try {
      await browserWorkspaceCalls(server)(browserWorkspaceOps.create, { name: "Private record text 5489" });
      const page = await launchCdpPage();
      try {
        await desktop(page, server.url);
        await mobile(page);
        await browserWorkspaceCalls(server)(browserWorkspaceOps.updatePlugins, { disable: ["component-inspector"] });
        await page.navigate(server.url);
        await page.waitFor("Boolean(document.querySelector('[data-testid=ui-shell]'))");
        await page.evalJs(toggle);
        await page.evalJs(key("k", { ctrlKey: true }));
        assert.equal(
          await page.evalJs(
            `${exists} || Boolean(${button("Component inspector")}) || Boolean(document.querySelector('[data-ui-inspect]'))`,
          ),
          false,
        );
      } finally {
        await page.close();
      }
    } finally {
      await server.stop();
    }
  },
);
