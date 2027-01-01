import { z } from "zod";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { browserWorkspaceCalls, browserWorkspaceOps as ops } from "../test-support/browser-workspace-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { launchCdpPage, startMemoryWebServer, type CdpPage } from "./ui-browser-cdp.test.ts";

const LONG_MILESTONE =
  "Dogfooding madarch kernel-v2: verification milestone with an extremely long title that wraps inside menu";
const MS_SEL = "main#workspace[data-page='object'][data-route='object/milestone'] h1";
const COL_SEL = "main#workspace[data-page='collection'][data-route='collection/milestone.list'] h1";
const TASK_SEL = "main#workspace[data-page='object'][data-route='object/work.task'] h1";

type Pt = { x: number; y: number };
interface PageMetrics {
  readonly h1FontSize: string;
  readonly h1Left: number;
  readonly workspacePadLeft: string;
  readonly workspacePadRight: string;
  readonly switcherWidth: number;
  readonly switcherRight: number;
  readonly switcherLabelWidth: number;
  readonly switcherLabelScrollWidth: number;
  readonly switcherLabelClientWidth: number;
  readonly dividerDisplay: string;
}
interface FormMetrics {
  readonly fieldsetRight: number;
  readonly fieldsetScrollWidth: number;
  readonly fieldsetClientWidth: number;
  readonly triggers: readonly { left: number; right: number; text: string }[];
  readonly inputRight: number;
  readonly collectionBtn: Pt;
}
interface MenuMetrics {
  readonly foundLongItem: boolean;
  readonly menuLeft: number;
  readonly menuRight: number;
  readonly menuWidth: number;
  readonly longItemRight: number;
  readonly longItemHeight: number;
  readonly longItemScrollWidth: number;
  readonly longItemClientWidth: number;
}

async function openRoute(page: CdpPage, baseUrl: string, hash: string, readySelector: string): Promise<void> {
  await (hash ? page.evalJs(`location.hash = ${JSON.stringify(hash)}`) : page.navigate(`${baseUrl}/`));
  await page.waitFor(`Boolean(document.querySelector(${JSON.stringify(readySelector)}))`);
}

async function measurePage(page: CdpPage): Promise<PageMetrics> {
  return page.evalJs<PageMetrics>(`(() => {
    const h1 = document.querySelector("main#workspace h1"), ws = document.querySelector("main#workspace");
    const btn = document.querySelector(".shell-product-switcher button[aria-haspopup='menu']"), label = btn.querySelector("span");
    const divider = document.querySelector(".shell-product-divider"), wsStyle = getComputedStyle(ws);
    return {
      h1FontSize: getComputedStyle(h1).fontSize, h1Left: Math.round(h1.getBoundingClientRect().left),
      workspacePadLeft: wsStyle.paddingLeft, workspacePadRight: wsStyle.paddingRight,
      switcherWidth: Math.round(btn.getBoundingClientRect().width), switcherRight: Math.round(btn.getBoundingClientRect().right),
      switcherLabelWidth: Math.round(label.getBoundingClientRect().width), switcherLabelScrollWidth: Math.round(label.scrollWidth),
      switcherLabelClientWidth: Math.round(label.clientWidth), dividerDisplay: divider ? getComputedStyle(divider).display : "none",
    };
  })()`);
}

async function measureForm(page: CdpPage, viewportWidth: number): Promise<FormMetrics> {
  const ready = `document.querySelectorAll("fieldset button[aria-haspopup='menu']").length >= 4`;
  const toggle = `[...document.querySelectorAll("button")].find((b) => /Добавить связь|Add relation/.test(b.textContent || ""))`;
  await page.waitFor(`${ready} || Boolean(${toggle})`);
  await page.evalJs(`if (!(${ready})) (${toggle})?.click()`);
  await page.waitFor(ready);
  const form = await page.evalJs<FormMetrics>(`(() => {
    const fs = document.querySelector("fieldset"), btns = [...fs.querySelectorAll("button[aria-haspopup='menu']")];
    btns[2].scrollIntoView({ block: "center" });
    const pt = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; };
    const triggers = btns.map((b) => { const r = b.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), text: (b.textContent || "").trim() }; });
    return {
      fieldsetRight: Math.round(fs.getBoundingClientRect().right), fieldsetScrollWidth: Math.round(fs.scrollWidth),
      fieldsetClientWidth: Math.round(fs.clientWidth), triggers,
      inputRight: Math.round(fs.querySelector("input").getBoundingClientRect().right), collectionBtn: pt(btns[2]),
    };
  })()`);
  assert.ok(form.fieldsetRight <= viewportWidth, `fieldset right ${String(form.fieldsetRight)}`);
  assert.ok(form.fieldsetScrollWidth <= form.fieldsetClientWidth + 1, "fieldset overflows internally");
  assert.ok(form.inputRight <= viewportWidth, `input right ${String(form.inputRight)}`);
  for (const t of form.triggers) {
    assert.ok(t.left >= 0 && t.right <= viewportWidth, `trigger "${t.text}" (${String(t.right)})`);
  }
  return form;
}

async function selectMilestoneCollection(page: CdpPage, pt: Pt): Promise<void> {
  await page.clickPoint(pt.x, pt.y);
  await page.waitFor(`Boolean(document.querySelector("[role='menu'] [role='menuitemradio']"))`);
  const itemPt = await page.evalJs<Pt | null>(`(() => {
    const el = [...document.querySelectorAll("[role='menu'] [role='menuitemradio']")].find((n) => /Вехи|Milestone/i.test(n.textContent || ""));
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  assert.ok(itemPt, "Milestone collection option not found in collection ChoiceMenu");
  await page.clickPoint(itemPt.x, itemPt.y);
  await page.waitFor(`!document.querySelector("[role='menu']")`);
}

async function openTargetMenu(page: CdpPage): Promise<void> {
  await page.waitFor(`!(document.querySelectorAll("fieldset button[aria-haspopup='menu']")[3]?.disabled ?? true)`);
  const pt = await page.evalJs<Pt>(`(() => {
    const btn = document.querySelectorAll("fieldset button[aria-haspopup='menu']")[3];
    btn.scrollIntoView({ block: "center" });
    const r = btn.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  await page.clickPoint(pt.x, pt.y);
  await page.waitFor(
    `(() => { const m = document.querySelector("[role='menu']"); const w = m?.closest("[data-radix-popper-content-wrapper]"); return Boolean(m) && (!w || !w.style.transform.includes("-200%")) && [...m.querySelectorAll("[role='menuitemradio']")].some((el) => (el.textContent || "").includes("verification milestone")); })()`,
  );
}

async function holdNextMilestoneList(page: CdpPage): Promise<() => Promise<void>> {
  await page.evalJs(`(() => {
    const orig = window.fetch.bind(window), gate = { orig, requested: false, release: () => {} };
    window.__msListGate = gate;
    window.fetch = async (u, init) => {
      const s = typeof u === "string" ? u : u instanceof Request ? u.url : String(u);
      if (s.includes("milestone.list")) { window.fetch = orig; gate.requested = true; await new Promise((r) => { gate.release = r; }); }
      return orig(u, init);
    };
  })()`);
  return async () => {
    await page.evalJs(
      `(() => { const g = window.__msListGate; if (!g) return; if (window.fetch !== g.orig) window.fetch = g.orig; g.release(); delete window.__msListGate; })()`,
    );
  };
}

async function selectMilestoneWithBarrier(page: CdpPage, collectionBtn: Pt): Promise<void> {
  const releaseMilestoneList = await holdNextMilestoneList(page);
  try {
    await selectMilestoneCollection(page, collectionBtn);
    await page.waitFor(`Boolean(window.__msListGate?.requested)`);
    const pending = await page.evalJs<{ count: number; targetDisabled: boolean }>(
      `(() => { const btns = [...document.querySelectorAll("fieldset button[aria-haspopup='menu']")]; return { count: btns.length, targetDisabled: btns[3]?.disabled ?? true }; })()`,
    );
    assert.ok(
      pending.count < 4 || pending.targetDisabled,
      `stale target menu remained available while milestone.list was pending (count=${String(pending.count)})`,
    );
  } finally {
    await releaseMilestoneList();
  }
}

async function measureOpenTargetMenu(page: CdpPage, viewportWidth: number): Promise<void> {
  const form = await measureForm(page, viewportWidth);
  await selectMilestoneWithBarrier(page, form.collectionBtn);
  await openTargetMenu(page);
  const menu = await page.evalJs<MenuMetrics>(`(() => {
    const m = document.querySelector("[role='menu']"), mr = m.getBoundingClientRect();
    const longItem = [...m.querySelectorAll("[role='menuitemradio']")].find((el) => (el.textContent || "").includes("verification milestone"));
    const ir = (longItem || m).getBoundingClientRect();
    return {
      foundLongItem: Boolean(longItem), menuLeft: Math.round(mr.left), menuRight: Math.round(mr.right), menuWidth: Math.round(mr.width),
      longItemRight: Math.round(ir.right), longItemHeight: Math.round(ir.height),
      longItemScrollWidth: Math.round((longItem || m).scrollWidth), longItemClientWidth: Math.round((longItem || m).clientWidth),
    };
  })()`);
  assert.ok(menu.foundLongItem, "expected long milestone option inside opened target ChoiceMenu");
  assert.ok(menu.menuLeft >= 0 && menu.menuRight <= viewportWidth, `menu right ${String(menu.menuRight)}`);
  assert.ok(menu.menuWidth <= viewportWidth - 16, `menu width ${String(menu.menuWidth)} exceeds 100vw - 2rem`);
  assert.ok(menu.longItemRight <= menu.menuRight + 1, "long menu item extends past menu box");
  assert.ok(menu.longItemScrollWidth <= menu.longItemClientWidth + 2, "long menu item overflows horizontally");
  if (viewportWidth <= 400) assert.ok(menu.longItemHeight > 32, `wrap ${String(menu.longItemHeight)}px`);
}

const idReply = z.object({ id: z.string().optional(), entity: z.object({ id: z.string().optional() }).optional() });
const createReply = idReply.extend({ value: idReply.nullish() }).transform((reply) => {
  const value = reply.value ?? reply;
  return value.entity?.id ?? value.id ?? "";
});
const createMilestone = defineEntityTestOperation(ops.milestone.create.name, createReply);
const createTask = defineEntityTestOperation(ops.task.create.name, createReply);

async function seedEntities(server: Awaited<ReturnType<typeof startMemoryWebServer>>) {
  await browserWorkspaceCalls(server)(ops.create, { name: "UI Test", template: "product-management", language: "ru" });
  const ms = { requestId: "ui-ms-1", identifier: "M-UI-1", name: LONG_MILESTONE, status: "active" };
  const causeId = (
    await browserWorkspaceCalls(server)(ops.requirement.create, {
      requestId: "task-cause",
      identifier: "FR-TASK-CAUSE",
      statement: "Task fixture requirement",
    })
  ).value.entity.id;
  const tk = { causeId, requestId: "ui-tk-1", id: "tsk-ui-1", title: "Mobile task", status: "todo" };
  const call = browserWorkspaceCalls(server);
  const [milestoneId, taskId] = await Promise.all([call(createMilestone, ms), call(createTask, tk)]);
  assert.ok(milestoneId && taskId, "seeded ids missing");
  return { milestoneId, taskId };
}

async function assertMobileViewport(page: CdpPage, url: string, ids: { milestoneId: string; taskId: string }) {
  await page.setViewport(390, 844);
  await openRoute(page, url, "", ".home-project-map h1");
  const home = await measurePage(page);
  assert.equal(home.h1FontSize, "21px");
  assert.equal(home.workspacePadLeft, "0px");
  assert.equal(home.workspacePadRight, "0px");
  assert.ok(home.h1Left <= 30, `expected single mobile padding (h1Left<=30), got ${String(home.h1Left)}`);
  assert.equal(home.dividerDisplay, "none");
  assert.ok(home.switcherWidth >= 96 && home.switcherRight <= 390, `switcher ${String(home.switcherWidth)}px`);
  assert.ok(home.switcherLabelWidth >= 60, `switcher label unreadable: ${String(home.switcherLabelWidth)}px`);
  await openRoute(page, url, `#object/milestone/${ids.milestoneId}`, MS_SEL);
  assert.equal((await measurePage(page)).h1FontSize, "21px");
  await openRoute(page, url, "#collection/milestone.list", COL_SEL);
  assert.equal((await measurePage(page)).h1FontSize, "21px");
  await openRoute(page, url, `#object/work.task/${ids.taskId}`, TASK_SEL);
  assert.equal((await measurePage(page)).h1FontSize, "21px");
  await measureOpenTargetMenu(page, 390);
}

async function assertDesktopViewport(page: CdpPage, url: string, ids: { milestoneId: string; taskId: string }) {
  await page.setViewport(1440, 900);
  await openRoute(page, url, "", ".home-project-map h1");
  const home = await measurePage(page);
  assert.equal(home.h1FontSize, "26px");
  assert.ok(home.switcherLabelScrollWidth <= home.switcherLabelClientWidth + 1, "desktop switcher label truncated");
  await openRoute(page, url, `#collection/milestone.list/${ids.milestoneId}`, MS_SEL);
  await page.waitFor(`location.hash === ${JSON.stringify(`#object/milestone/${ids.milestoneId}`)}`);
  assert.equal((await measurePage(page)).h1FontSize, "26px");
  await openRoute(page, url, `#object/work.task/${ids.taskId}`, TASK_SEL);
  assert.equal((await measurePage(page)).h1FontSize, "26px");
  await measureOpenTargetMenu(page, 1440);
}

void test(
  "browser regression: mobile/desktop title scale, shell padding, space-switcher, and open ChoiceMenu bounds",
  { timeout: 60_000 },
  async () => {
    const server = await startMemoryWebServer();
    const page = await launchCdpPage();
    try {
      const ids = await seedEntities(server);
      await page.navigate(server.url);
      await page.waitFor(`Boolean(document.querySelector(".shell-product-switcher"))`);
      await page.evalJs(`localStorage.setItem("madarch.language", "ru")`);
      await assertMobileViewport(page, server.url, ids);
      await assertDesktopViewport(page, server.url, ids);
    } finally {
      await page.close();
      await server.stop();
    }
  },
);
