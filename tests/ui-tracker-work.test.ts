import { expect, test } from "bun:test";
import { hashHref } from "../packages/contracts/ui/src/index.ts";
import { createTrackerHarness, flush } from "../test-support/ui-tracker-fixture.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

const clickBtn = (el: ParentNode, label: string) =>
  SharedReact.act(async () => {
    const btn = [...el.querySelectorAll("button")].find((b) => b.textContent === label);
    expect(btn).toBeDefined();
    btn?.click();
    await new Promise((r) => setTimeout(r, 30));
  });

type InputChange = (e: { target: { value: string }; currentTarget: { value: string } }) => void;

async function typeSearch(input: HTMLInputElement, value: string) {
  const propsKey = Object.keys(input).find((k) => k.startsWith("__reactProps$"));
  const reactProps = propsKey ? (input as unknown as Record<string, unknown>)[propsKey] : undefined;
  const onChange =
    reactProps && typeof reactProps === "object"
      ? (reactProps as { readonly onChange?: InputChange }).onChange
      : undefined;
  await SharedReact.act(async () => {
    input.value = value;
    onChange?.({ target: { value }, currentTarget: { value } });
    await flush();
  });
}

async function assertRowsFilters(host: HTMLElement) {
  const filterBar = host.querySelector(".ui-filter-bar");
  expect(filterBar).not.toBeNull();
  if (filterBar) {
    await clickBtn(filterBar, "done");
    expect(host.querySelectorAll("tbody tr")).toHaveLength(1);
    await clickBtn(filterBar, "done");
    expect(host.querySelectorAll("tbody tr")).toHaveLength(4);
  }
  const search = host.querySelector<HTMLInputElement>('input[type="search"]');
  expect(search).not.toBeNull();
  if (search) {
    await typeSearch(search, "Ship tracker");
    expect(host.querySelectorAll("tbody tr")).toHaveLength(1);
    await typeSearch(search, "nonexistent-xyz");
    expect(host.querySelectorAll("tbody tr")).toHaveLength(0);
    await clickBtn(host, "Reset filters");
    expect(host.querySelectorAll("tbody tr")).toHaveLength(4);
  }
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
    await assertRowsFilters(host);
  });
});

test("TrackerView uses ui.card for milestone links and single Progress bar", async () => {
  const h = createTrackerHarness();
  await h.mount(hashHref("tracker"), (host) => {
    expect(host.querySelectorAll('.ui-card-reading a[href^="#collection/milestone.list/"]')).toHaveLength(2);
    expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("25");
    expect(host.querySelector('[data-part="strip"]')).toBeNull();
  });
});
