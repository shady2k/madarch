import type { OperationDescriptor } from "@madarch/contract-operations";
import { route } from "@madarch/contract-ui";
import { alert, element, mount } from "./dom-host.ts";
import { describe, invoke } from "./operations-client.ts";
import { loadSlots } from "./slots.ts";

function markCurrent(): void {
  const active = location.hash || "#";
  for (const item of document.querySelectorAll<HTMLAnchorElement>("#navigation a")) {
    if (item.hash === active) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
}

async function mountNavigation(
  operations: readonly OperationDescriptor[],
  slots: ReturnType<typeof loadSlots>,
  signal: AbortSignal,
): Promise<void> {
  const nav = mount("#navigation");
  const nodes = await slots.renderRegion("navigation", operations, invoke, signal);
  if (!signal.aborted) nav.replaceChildren(...nodes);
}

async function renderNext(
  workspace: Element,
  operations: readonly OperationDescriptor[],
  slots: ReturnType<typeof loadSlots>,
  signal: AbortSignal,
  reload: () => void,
): Promise<void> {
  const currentRoute = route();
  const next = await slots.resolveRoutePage(currentRoute, operations, invoke, signal, {
    route: currentRoute,
    reload,
  });
  if (signal.aborted) return;
  workspace.replaceChildren(next);
  markCurrent();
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
        await mountNavigation(operations, slots, signal);
      }
      await renderNext(workspace, operations, slots, signal, () => {
        void render(true);
      });
    } catch (failure) {
      if (!signal.aborted) {
        workspace.replaceChildren(alert(failure instanceof Error ? failure.message : "Loading failed."));
      }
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
