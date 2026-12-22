import { expect, test } from "bun:test";
import { hashHref, record } from "../packages/contracts/ui/src/index.ts";
import { SharedReact } from "./ui-platform-widgets.ts";
import { createTrackerHarness, flush } from "../test-support/ui-tracker-fixture.ts";

test("tracker menu page supports live disable, stale deep link, and duplicate-free re-enable", async () => {
  const h = createTrackerHarness();
  await h.mount(hashHref("tracker"), async (host) => {
    expect(host.textContent).toContain("Tracker");
    expect(host.textContent).toContain("Stage 2");
    expect(host.textContent).toContain("Ship tracker");
    await SharedReact.act(h.disableTracker);
    await flush();
    expect(host.textContent).toContain("Page unavailable");
    expect(h.slots.navPages.some((p) => p.pageId === "tracker")).toBe(false);
    await SharedReact.act(h.enableTracker);
    await flush();
    expect(host.textContent).toContain("Ship tracker");
    expect(h.slots.navPages.filter((p) => p.pageId === "tracker")).toHaveLength(1);
  });
});

test("milestone tab isolates faults, removes live without reload, re-enables cleanly, and honors access revocation", async () => {
  const h = createTrackerHarness();
  await h.mount(hashHref("collection", "milestone.list", "ms-1"), async (host) => {
    expect(host.textContent).toContain("1 of 2 tasks done");
    expect(host.textContent).toContain("Completion criteria · 1");
    await SharedReact.act(() => {
      h.slots.update([
        {
          slot: "component",
          version: "1.0.1",
          url: "/broken.js",
          componentId: "view.tracker.milestone-work",
          framework: "react",
          render: () => {
            throw new Error("tracker boom");
          },
        },
      ]);
    });
    expect(host.textContent).toContain("Stage 2");
    expect(host.textContent).not.toContain("tracker boom");
    await SharedReact.act(h.disableTracker);
    await flush();
    expect(host.textContent).toContain("Stage 2");
    expect([...host.querySelectorAll('[role="tab"]')].some((n) => n.textContent === "Work progress")).toBe(false);
    await SharedReact.act(h.enableTracker);
    await flush();
    expect([...host.querySelectorAll('[role="tab"]')].filter((n) => n.textContent === "Work progress")).toHaveLength(1);
    h.revokeTasks();
    await SharedReact.act(h.access.bump);
    await flush();
    expect(host.textContent).toContain("Stage 2");
    expect([...host.querySelectorAll('[role="tab"]')].some((n) => n.textContent === "Work progress")).toBe(false);
  });
});

test("task move-stage action invokes atomic operation with revision and person block distinguishes linked, zero, and unlinked assignees", async () => {
  const h = createTrackerHarness();
  await h.mount(hashHref("collection", "task.list", "tsk-1"), async (host) => {
    const trigger = [...host.querySelectorAll("button")].find((b) => b.textContent === "Move to another stage");
    expect(trigger).toBeTruthy();
    await SharedReact.act(() => {
      trigger?.click();
    });
    await flush();
    const delivery = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "Delivery");
    expect(delivery).toBeTruthy();
    await SharedReact.act(() => {
      delivery?.click();
    });
    await flush();
    expect(h.moved).toHaveLength(1);
    expect(record(h.moved[0])?.taskId).toBe("tsk-1");
    expect(record(h.moved[0])?.toStageId).toBe("stg-2");
    expect(record(h.moved[0])?.expectedVersion).toBe(3);
  });
  await h.mount(hashHref("collection", "person.list", "per-alice"), (host) => {
    expect(host.textContent).toContain("My tasks");
    expect(host.textContent).toContain("Ship tracker");
    expect(host.textContent).not.toContain("Wire stages");
  });
  await h.mount(hashHref("collection", "person.list", "per-empty"), (host) => {
    expect(host.textContent).toContain("No tasks assigned.");
    expect(host.textContent).not.toContain("Assignee is not linked");
  });
  await h.mount(hashHref("collection", "person.list", "per-unlinked"), (host) => {
    expect(host.textContent).toContain("Assignee is not linked to this record.");
    expect(host.textContent).not.toContain("No tasks assigned.");
  });
});
