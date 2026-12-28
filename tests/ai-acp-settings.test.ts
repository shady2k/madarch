import { expect, test } from "bun:test";
import { probeAcpProfile } from "../plugins/ai/acp/src/probe.ts";
import { createMockAcpSpawner } from "./ai-acp-fixture.ts";

test("discovers categorized ACP options without prompting and reaps the probe", async () => {
  const mock = createMockAcpSpawner(() => Promise.reject(new Error("Unexpected prompt")), {
    configOptions: [
      {
        id: "backend",
        name: "Model",
        type: "select",
        category: "model",
        currentValue: "m",
        options: [{ group: "g", name: "Group", options: [{ value: "m", name: "Model M" }] }],
      },
      {
        id: "depth",
        name: "Effort",
        type: "select",
        category: "thought_level",
        currentValue: "high",
        options: [{ value: "high", name: "High" }],
      },
    ],
  });
  const result = await probeAcpProfile({ id: "p", command: "mock" }, AbortSignal.timeout(2000), mock.spawn);
  expect(result).toEqual({
    profileId: "p",
    model: [{ value: "m", label: "Model M" }],
    thoughtLevel: [{ value: "high", label: "High" }],
  });
  expect(mock.seenPrompts).toEqual([]);
  expect(mock.children[0]?.exited()).toBe(true);
});
