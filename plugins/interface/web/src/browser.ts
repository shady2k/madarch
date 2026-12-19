import type { OperationDescriptor } from "@madarch/contract-operations";
import { route, text, type UiComponentContext } from "@madarch/contract-ui";
import { alert, element, link, mount } from "./dom-host.ts";
import { loadSlots, mountWorkspaceTabs, routeComposedPage } from "./slots.ts";
import { maybeRenderOnboarding, mountChrome } from "./onboarding.ts";
import { describe, invoke, json } from "./operations-client.ts";
interface PluginInfo {
  readonly id: string;
  readonly description?: string;
  readonly status: string;
  readonly provides: readonly string[];
  readonly requires: readonly string[];
  readonly optional?: readonly string[];
}
function operationsView(operations: readonly OperationDescriptor[]): HTMLElement {
  const node = element("div");
  node.append(element("h1", "Operations"));
  if (!operations.length) node.append(element("p", "No operations are available in this workspace."));
  for (const op of operations) node.append(link(op.name, "operation", op.name), element("p", op.description));
  return node;
}
function operationForm(operation: OperationDescriptor, signal: AbortSignal): HTMLElement {
  const form = element("form");
  const label = element("label", "JSON input");
  const input = Object.assign(element("textarea"), { rows: 6, value: "{}" });
  label.append(input);
  const submit = element("button", "Invoke");
  const output = element("section");
  output.setAttribute("aria-live", "polite");
  form.append(label, submit, output);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitOperation(operation, input.value, submit, output, signal);
  });
  return form;
}
async function submitOperation(
  operation: OperationDescriptor,
  input: string,
  button: HTMLButtonElement,
  output: HTMLElement,
  signal: AbortSignal,
): Promise<void> {
  button.disabled = true;
  output.replaceChildren();
  try {
    const parsed: unknown = JSON.parse(input);
    output.append(element("pre", text(await invoke(operation.name, parsed, signal))));
  } catch (failure) {
    output.append(alert(failure instanceof Error ? failure.message : "Operation failed."));
  } finally {
    button.disabled = false;
  }
}
async function pluginsView(signal: AbortSignal): Promise<HTMLElement> {
  const [plugins, health] = await Promise.all([
    json<PluginInfo[]>("/api/plugins", { signal }),
    json<{ live: boolean; ready: boolean }>("/health", { signal }),
  ]);
  const node = element("div");
  const state = health.ready ? "Ready" : health.live ? "Starting" : "Stopped";
  node.append(
    element("h1", "Plugins"),
    element("p", `Kernel ${state.toLowerCase()} · ${String(plugins.length)} connected`),
  );
  for (const plugin of plugins) node.append(pluginView(plugin));
  return node;
}
function pluginView(plugin: PluginInfo): HTMLElement {
  const item = element("section", undefined, "record-section");
  item.append(element("h2", plugin.id), element("p", plugin.status));
  if (plugin.description) item.append(element("p", plugin.description));
  item.append(
    element("pre", text({ Provides: plugin.provides, Requires: plugin.requires, Optional: plugin.optional ?? [] })),
  );
  return item;
}
const RECORD_VIEWS: ReadonlySet<string | undefined> = new Set(["collection", "operation"]);
function page(
  operations: readonly OperationDescriptor[],
  signal: AbortSignal,
  slots: ReturnType<typeof loadSlots>,
): HTMLElement | Promise<HTMLElement> {
  const [view, name, id] = route();
  if (view === "plugins") return pluginsView(signal);
  if (view === "operations") return operationsView(operations);
  const composed = routeComposedPage(view, name, operations, invoke, signal, slots);
  if (composed) return composed;
  const renderComponent = (node: Parameters<typeof slots.renderComponent>[0], sig?: AbortSignal) =>
    slots.renderComponent(node, operations, invoke, sig ?? signal);
  if (!RECORD_VIEWS.has(view))
    return slots.views.home
      ? slots.views.home({ operations, invoke, signal, renderBlock: slots.renderBlock, renderComponent })
      : operationsView(operations);
  const operation = operations.find((candidate) => candidate.name === name);
  if (!operation) return alert("This operation is unavailable.");
  return view === "collection"
    ? collectionPage(operation, id, signal, slots, renderComponent)
    : operationPage(operation, signal);
}
function collectionPage(
  { name, collection }: OperationDescriptor,
  id: string | undefined,
  signal: AbortSignal,
  { views, renderBlock }: ReturnType<typeof loadSlots>,
  renderComponent: UiComponentContext["renderComponent"],
): HTMLElement | Promise<HTMLElement> {
  if (!collection) return alert("This collection is unavailable.");
  const page = { operation: name, metadata: collection, signal, invoke, renderComponent };
  if (id === undefined) return views.collection?.(page) ?? alert("Collection view is unavailable.");
  const relations = views.relations;
  return (
    views.object?.({ ...page, id, renderBlock, ...(relations ? { relations } : {}) }) ??
    alert("Object view is unavailable.")
  );
}
function operationPage(operation: OperationDescriptor, signal: AbortSignal): HTMLElement {
  const node = element("div");
  node.append(link("Operations", "operations"), element("h1", operation.name), element("p", operation.description));
  node.append(operationForm(operation, signal));
  return node;
}
function markCurrent(hasHome: boolean): void {
  const [view, name] = route();
  const active =
    view === "collection" || view === "page"
      ? link("", view, name ?? "").hash
      : link("", view || (hasHome ? "" : "operations")).hash;
  for (const item of document.querySelectorAll<HTMLAnchorElement>("#navigation a, #tabs a")) {
    if (item.hash === active) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
}
async function renderNext(
  workspace: Element,
  operations: readonly OperationDescriptor[],
  slots: ReturnType<typeof loadSlots>,
  signal: AbortSignal,
  onReload: () => void,
): Promise<void> {
  const onboard = await maybeRenderOnboarding(operations, slots, signal, onReload);
  if (!onboard) markCurrent(Boolean(slots.views.home) || slots.pages.has("home"));
  const next = onboard ?? (await page(operations, signal, slots));
  if (!signal.aborted) workspace.replaceChildren(next);
}

async function start(contributions: Parameters<typeof loadSlots>[0]): Promise<void> {
  const workspace = mount("#workspace");
  workspace.replaceChildren(element("p", "Loading workspace…"));
  const slots = loadSlots(contributions);
  let operations: readonly OperationDescriptor[] = [];
  let pending: AbortController | undefined;
  const render = async (reloadOps = false): Promise<void> => {
    pending?.abort();
    const { signal } = (pending = new AbortController());
    workspace.replaceChildren(element("p", "Loading…"));
    try {
      if (reloadOps) {
        operations = await describe();
        mountChrome(operations, slots);
        await mountWorkspaceTabs(slots, operations, invoke);
      }
      await renderNext(workspace, operations, slots, signal, () => {
        void render(true);
      });
    } catch (failure) {
      if (!signal.aborted)
        workspace.replaceChildren(alert(failure instanceof Error ? failure.message : "Loading failed."));
    }
  };
  window.addEventListener("hashchange", () => {
    void render(false);
  });
  await render(true);
}
export function boot(contributions: Parameters<typeof loadSlots>[0]): void {
  void start(contributions).catch(() => {
    mount("#workspace").replaceChildren(alert("Workspace unavailable."));
  });
}
