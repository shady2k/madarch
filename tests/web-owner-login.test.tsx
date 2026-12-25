import "./dom.ts";
import assert from "node:assert/strict";
import { spyOn, test } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { OwnerLoginRoot } from "../plugins/interface/web/src/oauth-consent.tsx";

const Card = ({ content }: { content: ReactNode }) => <>{content}</>;
const Alert = ({ children }: { children: ReactNode }) => <div role="alert">{children}</div>;
const Button = (props: React.ComponentProps<"button">) => <button {...props} />;

const slots = {
  component(id: string) {
    if (id === "ui.card") return Card;
    if (id === "ui.alert") return Alert;
    return Button;
  },
} as Parameters<typeof OwnerLoginRoot>[0]["slots"];

test("one-click owner sign-in recovers from HTTP rejection and reloads after success", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined };
  const previous = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  document.body.append(host);
  const reload = spyOn(window.location, "reload").mockImplementation(() => {});
  const fetchLogin = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  try {
    act(() => {
      root.render(<OwnerLoginRoot slots={slots} configured requiresSecret={false} />);
    });
    const button = host.querySelector("button");
    assert.ok(button);
    await act(() => {
      button.click();
      return Promise.resolve();
    });
    assert.ok(host.querySelector('[role="alert"]'));
    assert.equal(button.disabled, false);
    assert.equal(reload.mock.calls.length, 0);
    await act(() => {
      button.click();
      return Promise.resolve();
    });
    assert.equal(reload.mock.calls.length, 1);
    assert.equal(host.querySelector('[role="alert"]'), null);
  } finally {
    act(() => {
      root.unmount();
    });
    host.remove();
    reload.mockRestore();
    fetchLogin.mockRestore();
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});
