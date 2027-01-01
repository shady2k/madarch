import { z } from "zod";
import { fixtureUiContext } from "../test-support/ui-fixture-component.ts";
import "./dom.ts";
import { expect, test } from "bun:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import {
  OPS,
  useAgentSettings,
  type Profile,
  type Options,
  type SettingsState,
} from "../plugins/page/settings/src/ai-agent-state.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeContext(
  profiles: Profile[],
  onOptions: (input: { profileId: string }) => Promise<Options>,
): UiComponentContext {
  const ops = [OPS.list, OPS.read, OPS.options].map((name) => ({ name, owner: "ai", description: name }));
  return fixtureUiContext(
    {},
    {
      operations: ops,
      invoke: (name, input) => {
        if (name === OPS.list) return Promise.resolve(profiles);
        if (name === OPS.read)
          return Promise.resolve({ profileId: profiles[0]?.id ?? "", enabled: true, timeoutMs: 900000 });
        if (name === OPS.options) return onOptions(z.object({ profileId: z.string() }).parse(input));
        return Promise.reject(new Error(`Unexpected op: ${name}`));
      },
    },
  );
}

async function mountSettings(context: UiComponentContext) {
  let latest: SettingsState | undefined;
  function Probe() {
    latest = useAgentSettings(context);
    return null;
  }
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(() => {
    root.render(React.createElement(Probe));
    return Promise.resolve();
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return {
    get state() {
      return latest;
    },
    unmount: async () => {
      await act(() => {
        root.unmount();
        return Promise.resolve();
      });
      container.remove();
    },
  };
}

test("useAgentSettings updates profile status to connected when config-options succeeds", async () => {
  const ctx = makeContext([{ id: "codex", label: "Codex", status: "unavailable" }], () =>
    Promise.resolve({ model: [{ value: "m1", label: "Model 1" }], thoughtLevel: [{ value: "low", label: "Low" }] }),
  );
  const mounted = await mountSettings(ctx);
  try {
    expect(mounted.state?.config?.model[0]?.value).toBe("m1");
    expect(mounted.state?.profiles.find((p) => p.id === "codex")?.status).toBe("connected");
  } finally {
    await mounted.unmount();
  }
});

test("useAgentSettings updates profile status to unavailable when config-options fails", async () => {
  const ctx = makeContext([{ id: "codex", label: "Codex", status: "connected" }], () =>
    Promise.reject(new Error("probe failed")),
  );
  const mounted = await mountSettings(ctx);
  try {
    expect(mounted.state?.config).toBeUndefined();
    expect(mounted.state?.profiles.find((p) => p.id === "codex")?.status).toBe("unavailable");
  } finally {
    await mounted.unmount();
  }
});
