import { expect, it } from "bun:test";
import { createCompositionResolver } from "../apps/madarch/src/composition.ts";

for (const serve of [true, false]) {
  const mode = serve ? "serve" : "non-serve";
  it.each([
    { kind: "absent", selected: undefined, task: true, pack: true },
    { kind: "explicit", selected: new Set(["task", "pilot-entry"]), task: true, pack: true },
    { kind: "disabled default", selected: new Set(["pilot-entry"]), task: false, pack: true },
    { kind: "empty", selected: new Set<string>(), task: false, pack: false },
  ])(`${mode} uses one selection for $kind composition`, ({ selected, task, pack }) => {
    const resolver = createCompositionResolver({
      policy: { required: new Map(), available: new Set(), defaults: new Set(["task"]) },
      fallbackPluginIds: serve ? [] : ["product-management"],
      workspaceId: () => "ws",
      enabledPlugins: () => selected,
    });
    resolver.registerPackEntities(["pilot-entry"]);
    const discovery = resolver.host.operationVisibility(
      new Map([
        ["task", "task"],
        ["pilot-entry", "pilot-entry"],
        ["tracker", "tracker"],
      ]),
      "ws",
    );
    const permissions = resolver.host.permissions("ws");
    expect({
      taskSlot: resolver.web.isUiSlotEnabled("entity.task.ui"),
      taskDiscovery: discovery("task", "task.list"),
      taskGrant: permissions.includes("task.read"),
      packSelected: resolver.isEnabled("ws", "pilot-entry"),
      packDiscovery: discovery("pilot-entry", "pilot-entry.list"),
      packGrant: permissions.includes("pilot-entry.write"),
      unrelatedPresetGrant: permissions.includes("tracker.read"),
    }).toEqual({
      taskSlot: task,
      taskDiscovery: task,
      taskGrant: task,
      packSelected: pack,
      packDiscovery: pack,
      packGrant: pack,
      unrelatedPresetGrant: false,
    });
  });
}

it("uses the explicit host selection without looking up a workspace", () => {
  const resolver = createCompositionResolver({
    policy: { required: new Map(), available: new Set(), defaults: new Set() },
    fallbackPluginIds: ["task"],
    workspaceId: () => "",
    enabledPlugins: () => {
      throw new Error("No workspace to look up");
    },
  });
  expect(resolver.web.isUiSlotEnabled("entity.person.ui")).toBe(true);
  expect(resolver.isEnabled("", "person")).toBe(false);
  expect(resolver.host.permissions("")).toContain("task.read");
  expect(resolver.host.operationVisibility(new Map([["task", "task"]]), "")("task", "task.list")).toBe(true);
});
