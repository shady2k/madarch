import "./dom.ts";
import type { AutomationRule } from "../packages/contracts/automation/src/index.ts";
import { graphRow, type GraphRow, type GraphValue } from "../packages/contracts/graph/src/index.ts";
import type { JsonValue } from "../packages/contracts/object/src/index.ts";
import PageLoading from "../plugins/ui/page-loading/src/browser.tsx";
import { createElement } from "react";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type {
  UiChoiceMenuProps,
  UiComponentContext,
  UiReactComponentProps,
} from "../packages/contracts/ui/src/index.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import Alert from "../plugins/ui/alert/src/browser.tsx";
import AutomationWorkspace from "../plugins/ui/automation-workspace/src/browser.tsx";
import ConfirmationPanel from "../plugins/ui/confirmation-panel/src/browser.tsx";
import OfflineAction from "../plugins/ui/offline-action/src/browser.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Breadcrumb from "../plugins/ui/breadcrumb/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import CollectionView from "../plugins/ui/collection-view/src/browser.tsx";
import DefinitionList from "../plugins/ui/definition-list/src/browser.tsx";
import Disclosure from "../plugins/ui/disclosure/src/browser.tsx";
import LogViewer from "../plugins/ui/log-viewer/src/browser.tsx";
import Dialog from "../plugins/ui/dialog/src/browser.tsx";
import FilterBar from "../plugins/ui/filter-bar/src/browser.tsx";
import Form from "../plugins/ui/form/src/browser.tsx";
import Icon from "../plugins/ui/icon/src/browser.tsx";
import Input from "../plugins/ui/input/src/browser.tsx";
import Header from "../plugins/ui/page-header/src/browser.tsx";
import PluginDirectory from "../plugins/ui/plugin-directory/src/browser.tsx";
import MetadataLine from "../plugins/ui/metadata-line/src/browser.tsx";
import ProgressBreakdown from "../plugins/ui/progress-breakdown/src/browser.tsx";
import SegmentedChoice from "../plugins/ui/segmented-choice/src/browser.tsx";
import RecordInspector from "../plugins/ui/record-inspector/src/browser.tsx";
import ServerFolderPicker from "../plugins/ui/server-folder-picker/src/browser.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import Table from "../plugins/ui/table/src/browser.tsx";
import Automations from "../plugins/page/automations/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function ChoiceStub({ props }: UiReactComponentProps<UiChoiceMenuProps>) {
  if (!props) return null;
  return createElement(
    "select",
    {
      "aria-label": props.label,
      value: props.value,
      disabled: Boolean(props.disabledReason),
      onChange: (event: { target: { value: string } }) => {
        props.onChange(event.target.value);
      },
    },
    props.options.map((option) => createElement("option", { key: option.value, value: option.value }, option.label)),
  );
}
function TestInput(wp: Parameters<typeof Input>[0]) {
  const { onChange, ...rest } = wp.props ?? {};
  if (rest.type === "checkbox") return Input(wp);
  return Input({ ...wp, props: { ...rest, onInput: onChange } as NonNullable<Parameters<typeof Input>[0]["props"]> });
}
const lookup = createComponentLookup(
  new Map([
    ["ui.alert", { render: Alert, framework: "react" as const }],
    ["ui.automation-workspace", { render: AutomationWorkspace, framework: "react" as const }],
    ["ui.confirmation-panel", { render: ConfirmationPanel, framework: "react" as const }],
    ["ui.offline-action", { render: OfflineAction, framework: "react" as const }],
    ["ui.breadcrumb", { render: Breadcrumb, framework: "react" as const }],
    ["ui.badge", { render: Badge, framework: "react" as const }],
    ["ui.button", { render: Button, framework: "react" as const }],
    ["ui.card", { render: Card, framework: "react" as const }],
    ["ui.collection-view", { render: CollectionView, framework: "react" as const }],
    ["ui.definition-list", { render: DefinitionList, framework: "react" as const }],
    ["ui.disclosure", { render: Disclosure, framework: "react" as const }],
    ["ui.log-viewer", { render: LogViewer, framework: "react" as const }],
    ["ui.dialog", { render: Dialog, framework: "react" as const }],
    ["ui.choice-menu", { render: ChoiceStub, framework: "react" as const }],
    ["ui.field-label", { render: Form, framework: "react" as const }],
    ["ui.form-actions", { render: Form, framework: "react" as const }],
    ["ui.form-layout", { render: Form, framework: "react" as const }],
    ["ui.form-field", { render: Form, framework: "react" as const }],
    ["ui.filter-bar", { render: FilterBar, framework: "react" as const }],
    ["ui.form", { render: Form, framework: "react" as const }],
    ["ui.icon", { render: Icon, framework: "react" as const }],
    ["ui.input", { render: TestInput, framework: "react" as const }],
    ["ui.page-header", { render: Header, framework: "react" as const }],
    ["ui.plugin-directory", { render: PluginDirectory, framework: "react" as const }],
    ["ui.metadata-line", { render: MetadataLine, framework: "react" as const }],
    ["ui.progress-breakdown", { render: ProgressBreakdown, framework: "react" as const }],
    ["ui.segmented-choice", { render: SegmentedChoice, framework: "react" as const }],
    ["ui.record-inspector", { render: RecordInspector, framework: "react" as const }],
    ["ui.page-loading", { render: PageLoading, framework: "react" as const }],
    ["ui.server-folder-picker", { render: ServerFolderPicker, framework: "react" as const }],
    ["ui.tabs", { render: Tabs, framework: "react" as const }],
    ["ui.table", { render: Table, framework: "react" as const }],
  ]),
);

const fillOp: OperationDescriptor = {
  name: "fill.run",
  owner: "fill",
  description: "Run fill",
  locales: { en: { title: "Run fill" }, ru: { title: "Запуск заполнения" } },
  dispatch: {
    sourceSelection: { operation: "connections.list", page: "sources", path: ["source", "id"] },
    fields: [
      { path: ["source", "revision"], label: "source", type: "string" },
      { path: ["mode"], label: "mode", type: "choice", options: [{ value: "deterministic", label: "deterministic" }] },
      { path: ["kinds"], label: "kinds", type: "entity-kinds" },
    ],
    locales: { en: { source: "Git revision", mode: "Mode", kinds: "Entity types" }, ru: {} },
  },
};
const kindOp: OperationDescriptor = {
  name: "task.list",
  owner: "task",
  description: "List tasks",
  entityKind: "task",
  locales: { en: { title: "List tasks" }, ru: { title: "Список задач" } },
  collection: {
    space: "RAW_SPACE",
    label: "Tasks",
    columns: [],
    locales: {
      en: { label: "Tasks", description: "Task records", space: "Entities" },
      ru: { label: "Задачи", description: "Записи задач", space: "Сущности" },
    },
  },
};
export const automationOps = {
  rules: { name: "automation.rule.list", owner: "automation-operations", description: "List rules" },
  runs: { name: "automation.run.list", owner: "automation-operations", description: "List runs" },
  getRun: { name: "automation.run.get", owner: "automation-operations", description: "Read run" },
  cancel: { name: "automation.run.cancel", owner: "automation-operations", description: "Cancel run" },
  start: { name: "automation.run.start", owner: "automation-operations", description: "Start" },
  update: { name: "automation.rule.update", owner: "automation-operations", description: "Update" },
  preview: { name: "automation.schedule.preview", owner: "automation-operations", description: "Preview" },
  connections: { name: "connections.list", owner: "fill", description: "Connections" },
  fillStatus: { name: "fill.status", owner: "fill", description: "Fill status" },
  workspace: { name: "workspace.current", owner: "workspace", description: "Workspace" },
} satisfies Record<string, OperationDescriptor>;

const ops: OperationDescriptor[] = [...Object.values(automationOps), fillOp, kindOp];
export type AutomationCall = { readonly op: string; readonly input: GraphRow };

export function makeRule(
  trigger: AutomationRule["trigger"] | { readonly cron: string },
  name = "Fill from sources",
  ruleId = "fill-from-sources",
) {
  return { ruleId, revision: "r1", name, enabled: true, trigger, operation: "fill.run" };
}
export function makeContext(
  route: string[],
  invoke: UiComponentContext["invoke"],
  operationNames?: readonly string[],
): UiComponentContext {
  return {
    component: lookup,
    operations: operationNames ? ops.filter((op) => operationNames.includes(op.name)) : ops,
    props: { automations: PRODUCT_MANAGEMENT_PRESET.views.automations },
    componentId: "page.automations",
    instanceId: "automations-test",
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    route,
    signal: new AbortController().signal,
    invoke,
  };
}
export function repliesInvoke(
  replies: Readonly<Record<string, JsonValue | GraphValue | undefined>>,
  calls: Pick<AutomationCall[], "push"> = [],
): UiComponentContext["invoke"] {
  return (name, input) => {
    calls.push({ op: name, input: graphRow.parse(input ?? {}) });
    return Promise.resolve(replies[name] ?? {});
  };
}
export async function flush() {
  await SharedReact.act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}
export async function mountAutomations(ctx: UiComponentContext): Promise<HTMLElement> {
  const host = document.createElement("main");
  document.body.append(host);
  await SharedReact.act(async () => {
    host.append(mountReactComponent(Automations, ctx));
    await Promise.resolve();
    await Promise.resolve();
  });
  return host;
}
export async function setSelectValue(select: HTMLSelectElement, value: string) {
  await SharedReact.act(() => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
export async function setInputValue(input: HTMLInputElement, value: string) {
  await SharedReact.act(async () => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
}
export async function clickButton(host: HTMLElement, pattern: RegExp) {
  const button = [...host.querySelectorAll("button")].find((item) => pattern.test(item.textContent));
  if (!button) throw new Error(`Missing button: ${String(pattern)}`);
  await SharedReact.act(async () => {
    button.click();
    await Promise.resolve();
  });
  return button;
}
