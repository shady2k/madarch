import type { OperationDescriptor } from "@madarch/contract-operations";
import { record } from "@madarch/contract-ui";
import { link, mount } from "./dom-host.ts";
import { invoke } from "./operations-client.ts";
import type { loadSlots } from "./slots.ts";

export function mountChrome(operations: readonly OperationDescriptor[], slots: ReturnType<typeof loadSlots>): void {
  const nav = mount("#navigation");
  nav.replaceChildren(link("Operations", "operations"), link("Plugins", "plugins"));
  const navigation = slots.views.navigation?.(operations);
  if (navigation) nav.append(navigation);
  if (slots.views.tabs) mount("#tabs").replaceChildren(slots.views.tabs(operations));
}

export async function maybeRenderOnboarding(
  operations: readonly OperationDescriptor[],
  slots: ReturnType<typeof loadSlots>,
  signal: AbortSignal,
  onReady: () => void,
): Promise<HTMLElement | undefined> {
  const renderOnboarding = slots.views.onboarding;
  if (!renderOnboarding || !operations.some((op) => op.name === "workspace.current")) return undefined;
  const current = await invoke("workspace.current", {}, signal).catch(() => undefined);
  if (record(current)?.workspace) return undefined;
  return renderOnboarding({
    invoke,
    signal,
    onReady,
    renderComponent: (node, sig) => slots.renderComponent(node, operations, invoke, sig ?? signal),
  });
}
