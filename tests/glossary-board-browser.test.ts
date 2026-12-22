import assert from "node:assert/strict";
import type { CdpPage } from "./ui-browser-cdp.test.ts";

async function assertBoardColors(page: CdpPage, theme: "light" | "dark"): Promise<void> {
  const matches = await page.evalJs<boolean[]>(`(async () => {
    document.documentElement.dataset.theme = ${JSON.stringify(theme)};
    const group = document.querySelector(".gl-page section[class*=surface-soft]");
    const probe = document.createElement("span");
    probe.style.color = "var(--border)";
    probe.style.backgroundColor = "var(--surface-card)";
    group.append(probe);
    const expected = getComputedStyle(probe);
    const border = expected.color;
    const surface = expected.backgroundColor;
    const cards = [...group.querySelectorAll("button")];
    await Promise.allSettled(cards.flatMap((card) => card.getAnimations().map((animation) => animation.finished)));
    probe.remove();
    return cards.map((card) => {
      const actual = getComputedStyle(card);
      return actual.borderTopColor === border && parseFloat(actual.borderTopWidth) > 0 &&
        actual.backgroundColor === surface;
    });
  })()`);
  assert.deepEqual(matches, [true, true], `${theme}: cards must show the themed surface and border`);
}

export async function verifyBoard(page: CdpPage, url: string): Promise<void> {
  await page.navigate(`${url}/#glossary?view=board`);
  await page.waitFor(`[...document.querySelectorAll("main button")].some((b) => b.textContent.includes("TRM-1"))`);
  const board = await page.evalJs<{ columns: number; heights: number[] }>(`(() => {
    const group = document.querySelector(".gl-page section[class*=surface-soft]");
    return {
      columns: group?.parentElement.children.length ?? 0,
      heights: [...(group?.querySelectorAll("button") ?? [])].map((card) => card.getBoundingClientRect().height),
    };
  })()`);
  assert.equal(board.columns, 1);
  assert.equal(board.heights.length, 2);
  assert.ok((board.heights[0] ?? 0) > 0);
  assert.equal(board.heights[0], board.heights[1]);
  await assertBoardColors(page, "light");
  await assertBoardColors(page, "dark");
}
