import { useState } from "react";
import type {
  UiComponentContext,
  UiPluginDirectoryProps,
  UiPluginSwitchState,
} from "../../../packages/contracts/ui/src/index.ts";
import { createComponentLookup } from "../../../plugins/interface/web/src/react-registry.tsx";
import Badge from "../../../plugins/ui/badge/src/browser.tsx";
import Button from "../../../plugins/ui/button/src/browser.tsx";
import Card from "../../../plugins/ui/card/src/browser.tsx";
import Icon from "../../../plugins/ui/icon/src/browser.tsx";
import PluginDirectory from "../../../plugins/ui/plugin-directory/src/browser.tsx";
import PluginSwitch from "../../../plugins/ui/plugin-switch/src/browser.tsx";

const lookup = createComponentLookup(
  new Map([
    ["ui.badge", { render: Badge, framework: "react" }],
    ["ui.button", { render: Button, framework: "react" }],
    ["ui.card", { render: Card, framework: "react" }],
    ["ui.icon", { render: Icon, framework: "react" }],
    ["ui.plugin-switch", { render: PluginSwitch, framework: "react" }],
  ]),
);

export const directoryContext: UiComponentContext = {
  instanceId: "fixture",
  componentId: "ui.plugin-directory",
  operations: [],
  invoke: () => Promise.resolve({}),
  signal: new AbortController().signal,
  renderBlock: () => document.createElement("div"),
  renderComponent: () => Promise.resolve(document.createElement("div")),
  component: lookup,
  hasReactComponent: (id) => id === "ui.component-inspector",
};

const dependency = { id: "source", label: "Sample source" };
const dependents = [
  { id: "diagram", label: "Diagram" },
  { id: "list", label: "List" },
];
const blockedItem = {
  id: "blocked",
  label: "Blocked plugin",
  description: "Blocked by active plugins",
  meta: "2",
  state: { status: "enabled" as const },
  dependents: { mode: "blocking" as const, plugins: dependents },
};
const warningItem = {
  id: "warning",
  label: "Warning plugin",
  description: "Used by active plugins",
  state: { status: "enabled" as const },
  dependents: { mode: "warning" as const, plugins: dependents },
};

export function groups(typeState: UiPluginSwitchState): UiPluginDirectoryProps["groups"] {
  return [
    {
      id: "example",
      title: "Example plugins",
      items: [
        {
          id: "type",
          label: "Sample type",
          description: "Sample records",
          meta: "4",
          state: typeState,
          href: "#records",
          aboutHref: "#about",
          retainsRecords: true,
        },
        {
          id: "system",
          label: "Core plugin",
          state: { status: "locked", enabled: true, reason: "Required by the workspace" },
        },
        { id: "optional", label: "Optional plugin", state: { status: "disabled" }, dependenciesToEnable: [dependency] },
        blockedItem,
        warningItem,
      ],
    },
  ];
}

export function DirectoryFixture() {
  const [typeState, setTypeState] = useState<UiPluginSwitchState>({ status: "enabled" });
  return (
    <PluginDirectory
      context={directoryContext}
      props={{
        groups: groups(typeState),
        onChange: (id, enabled) => {
          if (id === "type") setTypeState({ status: "pending", enabled: !enabled });
        },
      }}
    />
  );
}
