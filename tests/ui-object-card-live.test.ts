import { test, expect } from "bun:test";
import { hashHref } from "../packages/contracts/ui/src/index.ts";
import type { createVersionBus } from "../plugins/interface/web/src/react-registry.tsx";
import type { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { SharedReact } from "./ui-platform-widgets.ts";
import {
  fixture,
  withWorkspace,
  cardHref,
  component,
  notes,
  flush,
  tab,
  createElement,
} from "../test-support/ui-object-card-fixture.ts";

test("open card survives a broken extension, live removal and access invalidation", async () => {
  const f = fixture();
  await withWorkspace(f, cardHref, (host, access) => verifyLifecycle(host, f.slots, access, f.revoke));
});

async function verifyLifecycle(
  host: HTMLElement,
  slots: ReturnType<typeof loadSlots>,
  access: ReturnType<typeof createVersionBus>,
  revoke: () => void,
) {
  await flush();
  expect(host.textContent).toContain("Notes for a");
  await SharedReact.act(() => {
    slots.update([
      component("fixture.notes", () => {
        throw new Error("private fixture error");
      }),
    ]);
  });
  expect(host.textContent).toContain("The card");
  expect(host.textContent).not.toContain("private fixture error");
  await SharedReact.act(() => {
    slots.update({ changed: [], removed: [{ slot: "object-extension", id: tab.extensionId }] });
  });
  await flush();
  expect(host.textContent).toContain("Base record");
  expect(host.textContent).not.toContain("Notes");
  await SharedReact.act(() => {
    slots.update([tab, tab, component("fixture.notes", () => createElement("p", null, "Notes restored"))]);
  });
  await flush();
  expect(host.textContent).toContain("Notes restored");
  expect([...host.querySelectorAll('[role="tab"]')].filter((node) => node.textContent === "Notes")).toHaveLength(1);
  revoke();
  await SharedReact.act(access.bump);
  await flush();
  expect(host.textContent).not.toContain("Notes restored");
  expect(host.textContent).toContain("Base record");
}

test("a declaration appears on the open card when its React component arrives later", async () => {
  const f = fixture(false);
  await withWorkspace(f, cardHref, async (host) => {
    await SharedReact.act(() => {
      f.slots.update([tab]);
    });
    await flush();
    expect(host.textContent).toContain("Base record");
    expect(host.textContent).not.toContain("Notes");
    await SharedReact.act(() => {
      f.slots.update([notes]);
    });
    await flush();
    expect(host.textContent).toContain("Notes for a");
  });
});

test("removing a standalone page clears the already-open view and its old direct link", async () => {
  const f = fixture();
  await withWorkspace(f, cardHref, async (host) => {
    await flush();
    expect(host.textContent).toContain("The card");
    await SharedReact.act(() => {
      f.slots.update({ changed: [], removed: [{ slot: "page", id: "card" }] });
    });
    expect(host.textContent).toContain("Page unavailable");
    expect(location.hash).toBe(cardHref);
    await SharedReact.act(() => {
      history.replaceState(null, "", hashHref("page", "card"));
      window.dispatchEvent(new Event("hashchange"));
    });
    await flush();
    expect(host.textContent).toContain("Page unavailable");
    expect(host.textContent).not.toContain("The card");
  });
});
