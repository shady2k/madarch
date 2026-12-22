import assert from "node:assert/strict";
import { test } from "node:test";
import { SharedReact } from "./ui-platform-widgets.ts";
import { messages } from "../packages/contracts/i18n/src/index.ts";
import { hashHref } from "../packages/contracts/ui/src/index.ts";
import {
  BOTH_OPS,
  click,
  esc,
  makeCtx,
  mountAt,
  navigateWithinMount,
  openAbout,
  TASK_OP,
  TASKS,
  withEnv,
} from "./collection-doop-fixture.ts";

void test("Header: single visual switcher with count badge, no duplicate visible h1, single type keeps visible h1", () =>
  withEnv(true, async (root) => {
    await mountAt(root, hashHref("collection", "task.list"), makeCtx(BOTH_OPS));
    const header = root.querySelector("header.page-header-entity");
    assert.ok(header?.className.includes("[&_h1]:sr-only"));
    assert.ok(root.querySelector('[data-testid="entity-type-switcher"]'));
    assert.equal(root.querySelector('[data-testid="collection-count"]')?.textContent, "18");
    const single = [TASK_OP, { name: "task.schema", owner: "task", description: "Schema" }];
    await mountAt(root, hashHref("collection", "task.list"), makeCtx(single));
    const singleHeader = root.querySelector("header.page-header-entity");
    assert.ok(singleHeader && !singleHeader.className.includes("[&_h1]:sr-only"));
    assert.equal(root.querySelector('[data-testid="entity-type-switcher"]'), null);
  }));

void test("Mobile 390px: About type button opens type info and default view stays list without view=board", () =>
  withEnv(false, async (root) => {
    await mountAt(root, `${hashHref("collection", "task.list")}?q=Alpha`, makeCtx(BOTH_OPS));
    assert.doesNotMatch(location.hash, /view=board/);
    assert.equal(root.querySelector("table.ui-table"), null);
    assert.equal(root.querySelectorAll('[data-testid="mobile-record-row"]').length, 7);
    const aboutBtn = root.querySelector('[data-testid="collection-about-type"]');
    assert.ok(aboutBtn);
    await click(aboutBtn);
    assert.match(root.textContent, /О типе/);
    assert.equal(root.querySelector('[role="tab"]'), null);
    await click([...root.querySelectorAll("button")].find((b) => b.textContent.includes("К записям")));
    assert.ok(root.querySelector('[data-testid="collection-about-type"]'));
  }));

void test("About view: human-readable source, status counts, and About type button", () =>
  withEnv(true, async (root) => {
    await mountAt(root, hashHref("collection", "task.list"), makeCtx(BOTH_OPS));
    const panel = await openAbout(root.querySelector('[data-testid="view-menu"]'), "view-menu-__about__");
    assert.match(panel.textContent, /Задачи/);
    assert.doesNotMatch(panel.textContent, /task\.list|Сущности/);
    assert.match(
      panel.querySelector('[data-testid="about-view-status-count-in_progress"]')?.textContent ?? "",
      /В работе\s*7/,
    );
    assert.match(
      panel.querySelector('[data-testid="about-view-status-count-todo"]')?.textContent ?? "",
      /К выполнению\s*11/,
    );
    const openType = panel.querySelector('[data-testid="about-view-open-type"]');
    assert.equal(openType?.textContent.trim(), "О типе «Задача»");
    await click(openType);
    assert.equal(document.body.querySelector('[data-testid="about-view-panel"]'), null);
    assert.match(location.hash, /tab=about/);
    await mountAt(
      root,
      hashHref("collection", "note.list"),
      makeCtx(BOTH_OPS, "note.list", [{ id: "n-1", title: "Note" }]),
    );
    const notePanel = await openAbout(root.querySelector('[data-testid="view-menu"]'), "view-menu-__about__");
    assert.equal(notePanel.querySelector('[data-testid="about-view-status-counts"]'), null);
    await esc();
  }));

for (const [language, expected] of [
  ["ru", "О типе «Задача»"],
  ["en", "About type “Task”"],
] as const) {
  void test(`About type uses collection metadata after a partial entity dictionary was loaded (${language})`, () =>
    withEnv(
      true,
      async (root) => {
        messages("entity.task", { en: { label: "Tasks" }, ru: { label: "Задачи" } })("label");
        await mountAt(root, hashHref("collection", "task.list"), makeCtx(BOTH_OPS));
        const panel = await openAbout(root.querySelector('[data-testid="view-menu"]'), "view-menu-__about__");
        assert.equal(panel.querySelector('[data-testid="about-view-open-type"]')?.textContent.trim(), expected);
      },
      language,
    ));
}

void test("Desktop default view: auto-selects board preserving q/facets, explicit list sticks, embedded stays list", () =>
  withEnv(true, async (root) => {
    await mountAt(root, `${hashHref("collection", "task.list")}?q=Alpha&facet.status=in_progress`, makeCtx(BOTH_OPS));
    assert.match(location.hash, /q=Alpha.*facet\.status=in_progress.*view=board/);
    assert.equal(root.querySelector("table.ui-table"), null);
    assert.deepEqual(
      [...root.querySelectorAll("section h3")].map((h) => h.textContent),
      ["В работе · 7"],
    );
    const panel = await openAbout(root.querySelector('[data-testid="view-menu"]'), "view-menu-__about__");
    assert.match(panel.querySelector('[data-testid="about-view-reason"]')?.textContent ?? "", /Вид по умолчанию/);
    await click(panel.querySelector('[data-testid="about-view-switch-list"]'));
    assert.match(location.hash, /q=Alpha.*facet\.status=in_progress.*view=list/);
    assert.equal(root.querySelectorAll("table.ui-table tbody tr").length, 7);
    await esc();
    await mountAt(root, `${hashHref("collection", "task.list")}?view=list&q=Alpha`, makeCtx(BOTH_OPS));
    assert.match(location.hash, /view=list&q=Alpha/);
    assert.ok(root.querySelector("table.ui-table"));
    await navigateWithinMount(`${hashHref("collection", "task.list")}?q=Alpha&facet.status=in_progress`);
    assert.match(location.hash, /q=Alpha.*facet\.status=in_progress.*view=board/);
    const embCtx = makeCtx(BOTH_OPS, "task.list", TASKS, { operation: "task.list", rows: TASKS });
    await mountAt(root, hashHref("collection", "milestone.list", "m-1"), embCtx);
    assert.doesNotMatch(location.hash, /view=board/);
    assert.ok(root.querySelector("table.ui-table"));
  }));

void test("A late schema response cannot persist board on another route", () =>
  withEnv(true, async (root) => {
    const schema = Promise.withResolvers<unknown>();
    const ctx = makeCtx(BOTH_OPS);
    await mountAt(root, hashHref("collection", "task.list"), {
      ...ctx,
      invoke: (op, input, signal) => (op === "task.schema" ? schema.promise : ctx.invoke(op, input, signal)),
    });
    const other = `${hashHref("collection", "note.list")}?q=keep`;
    await navigateWithinMount(other);
    await SharedReact.act(() => {
      schema.resolve({ fieldRules: { status: { type: "text", values: ["todo"] } } });
    });
    assert.equal(location.hash, other);
  }));
