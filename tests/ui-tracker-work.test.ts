import { expect, test } from "bun:test";
import { hashHref } from "../packages/contracts/ui/src/index.ts";
import { createTrackerHarness, flush } from "../test-support/ui-tracker-fixture.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

const clickBtn = (el: ParentNode, label: string) =>
  SharedReact.act(() => {
    [...el.querySelectorAll("button")].find((b) => b.textContent === label)?.click();
  });

async function typeSearch(input: HTMLInputElement, value: string) {
  await SharedReact.act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

test("MilestoneWork supports interactive stage selection, single Progress bar, and view.collection rows filters", async () => {
  const h = createTrackerHarness();
  await h.mount(hashHref("collection", "milestone.list", "ms-1"), async (host) => {
    const bar = host.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute("aria-valuenow")).toBe("25");
    expect(host.querySelector('[data-part="strip"]')).toBeNull();
    expect(host.querySelectorAll("tbody tr")).toHaveLength(4);
    expect(host.querySelectorAll(".ui-disclosure .ui-card-reading li")).toHaveLength(1);

    await clickBtn(host, "Discovery");
    await flush();
    expect(h.log.taskListQueries.some((q) => q.partOf === "stg-1")).toBe(true);
    expect(host.querySelector('[role="group"][aria-label="Stages"] button[aria-pressed="true"]')?.textContent).toBe(
      "Discovery",
    );
    expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("33");
    expect(host.querySelectorAll("tbody tr")).toHaveLength(3);

    await clickBtn(host, "All tasks");
    await flush();
    expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("25");
    expect(host.querySelectorAll("tbody tr")).toHaveLength(4);

    const search = host.querySelector<HTMLInputElement>('input[type="search"]');
    expect(search).not.toBeNull();
    if (search) {
      await typeSearch(search, "Ship tracker");
      expect(host.querySelectorAll("tbody tr")).toHaveLength(1);
      await typeSearch(search, "nonexistent-xyz");
      expect(host.querySelectorAll("tbody tr")).toHaveLength(0);
      await clickBtn(host, "Reset filter");
      expect(host.querySelectorAll("tbody tr")).toHaveLength(4);
    }
  });
});

test("TrackerView uses ui.card for milestone links and single Progress bar", async () => {
  const h = createTrackerHarness();
  await h.mount(hashHref("tracker"), (host) => {
    expect(host.querySelectorAll('.ui-card-reading a[href^="#collection/milestone.list/"]')).toHaveLength(1);
    expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("25");
    expect(host.querySelector('[data-part="strip"]')).toBeNull();
  });
});
