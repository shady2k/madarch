import type { OperationDescriptor } from "@madarch/contract-operations";
import { collection } from "./collection.ts";
import { details } from "./content.ts";
import { alert, element, link, mount, route } from "./dom.ts";
import { activeNavigation, navigation } from "./navigation.ts";

interface PluginInfo {
  readonly id: string;
  readonly description?: string;
  readonly status: string;
  readonly provides: readonly string[];
  readonly requires: readonly string[];
  readonly optional?: readonly string[];
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) throw new Error(`Request failed (${String(response.status)}).`);
  return (await response.json()) as T;
}

async function invoke(operation: string, input: unknown, signal: AbortSignal): Promise<unknown> {
  const response = await json<{ value: unknown }>(`/api/operations/invoke?name=${encodeURIComponent(operation)}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-madarch-request": "invoke" },
    body: JSON.stringify(input),
    signal,
  });
  return response.value;
}

async function describe(): Promise<OperationDescriptor[]> {
  const names = await json<string[]>("/api/operations");
  return Promise.all(
    names.map((name) => json<OperationDescriptor>(`/api/operations/describe?name=${encodeURIComponent(name)}`)),
  );
}

function operationsView(operations: readonly OperationDescriptor[]): HTMLElement {
  const node = element("div");
  node.append(element("h1", "Operations"));
  if (!operations.length) node.append(element("p", "No operations are available in this workspace."));
  for (const operation of operations) {
    node.append(link(operation.name, "operation", operation.name), element("p", operation.description));
  }
  return node;
}

function operationForm(operation: OperationDescriptor, signal: AbortSignal): HTMLElement {
  const form = element("form");
  const label = element("label", "JSON input");
  const input = element("textarea");
  input.rows = 6;
  input.value = "{}";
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
    output.append(details(await invoke(operation.name, parsed, signal), operation.collection?.fields));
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
  item.append(details({ Provides: plugin.provides, Requires: plugin.requires, Optional: plugin.optional ?? [] }));
  return item;
}

async function page(operations: readonly OperationDescriptor[], signal: AbortSignal): Promise<HTMLElement> {
  const [view = "operations", name, id] = route();
  activeNavigation(view || "operations", name);
  if (view === "plugins") return pluginsView(signal);
  if (!["collection", "operation"].includes(view)) return operationsView(operations);
  const operation = operations.find((candidate) => candidate.name === name);
  if (!operation) return alert("This operation is unavailable.");
  if (view === "collection" && operation.collection) {
    return collection({ name: operation.name, metadata: operation.collection, signal, invoke, id });
  }
  return operationPage(operation, signal);
}

function operationPage(operation: OperationDescriptor, signal: AbortSignal): HTMLElement {
  const node = element("div");
  node.append(link("Operations", "operations"), element("h1", operation.name), element("p", operation.description));
  node.append(operationForm(operation, signal));
  return node;
}

async function start(): Promise<void> {
  const workspace = mount("#workspace");
  workspace.replaceChildren(element("p", "Loading workspace…"));
  const operations = await describe();
  navigation(operations);
  let pending: AbortController | undefined;
  const render = async () => {
    pending?.abort();
    const { signal } = (pending = new AbortController());
    workspace.replaceChildren(element("p", "Loading…"));
    try {
      const next = await page(operations, signal);
      if (!signal.aborted) workspace.replaceChildren(next);
    } catch (failure) {
      if (!signal.aborted)
        workspace.replaceChildren(alert(failure instanceof Error ? failure.message : "Loading failed."));
    }
  };
  window.addEventListener("hashchange", () => {
    void render();
  });
  await render();
}

void start().catch(() => {
  mount("#workspace").replaceChildren(alert("Workspace unavailable. Reload to retry."));
});
