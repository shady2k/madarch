import { expect, test } from "bun:test";
import { extensionHttpFixture } from "../test-support/ui-extension-http-fixture.ts";
import {
  cardHref,
  component,
  createElement,
  fixture,
  flush,
  withWorkspace,
} from "../test-support/ui-object-card-fixture.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

function deferred() {
  let resolve = () => {};
  return {
    promise: new Promise<void>((r) => {
      resolve = r;
    }),
    resolve,
  };
}

function workspace(http: Awaited<ReturnType<typeof extensionHttpFixture>>) {
  const f = fixture();
  let received: number | undefined;
  f.slots.update([
    component("fixture.notes", ({ context }) =>
      createElement(
        "button",
        {
          id: "invoke-notes",
          onClick: () => {
            void context.invoke("notes.list", {}, context.signal).catch(() => undefined);
          },
        },
        "Invoke notes",
      ),
    ),
  ]);
  return {
    slots: f.slots,
    status: () => received,
    fetchFixture: (input: string | URL | Request, init?: RequestInit) => {
      const path = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!path.includes("name=notes.list")) return f.fetchFixture(input);
      return http.request(path, init).then((response) => {
        received = response.status;
        if (received === 404 || received === 422) f.revoke();
        return response;
      });
    },
  };
}

async function click(host: HTMLElement) {
  const button = host.querySelector<HTMLButtonElement>("#invoke-notes");
  expect(button).not.toBeNull();
  await SharedReact.act(() => {
    button?.click();
  });
}

test("real operations HTTP 404 refreshes discovery and hides the extension without losing the record", async () => {
  const http = await extensionHttpFixture(() => Promise.resolve("unused"));
  const f = workspace(http);
  try {
    await withWorkspace(f, cardHref, async (host) => {
      await flush();
      http.revoke();
      await click(host);
      await flush();
      expect(f.status()).toBe(404);
      expect(host.querySelector("#invoke-notes")).toBeNull();
      expect(host.textContent).toContain("Base record");
    });
  } finally {
    await http.stop();
  }
});

test("removing the mounted extension aborts an in-flight operation across the HTTP boundary", async () => {
  const entered = deferred();
  const aborted = deferred();
  const http = await extensionHttpFixture(
    (_input, ctx) =>
      new Promise((_resolve, reject) => {
        ctx.signal.addEventListener(
          "abort",
          () => {
            aborted.resolve();
            reject(new Error("aborted"));
          },
          { once: true },
        );
        entered.resolve();
      }),
  );
  const f = workspace(http);
  try {
    await withWorkspace(f, cardHref, async (host) => {
      await flush();
      await click(host);
      await entered.promise;
      await SharedReact.act(() => {
        f.slots.update({ changed: [], removed: [{ slot: "object-extension", id: "view.fixture:notes" }] });
      });
      await aborted.promise;
      await flush();
      expect(f.status()).toBe(422);
      expect(host.querySelector("#invoke-notes")).toBeNull();
      expect(host.textContent).toContain("Base record");
    });
  } finally {
    await http.stop();
  }
});
