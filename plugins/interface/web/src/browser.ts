import { t } from "./messages.ts";
import { createElement } from "react";
import { alert, element, mount } from "./dom-host.ts";
import { mountWorkspaceRoot } from "./react-mount.tsx";
import { createVersionBus } from "./react-registry.tsx";
import type { SlotUpdate } from "./slot-update.ts";
import { loadSlots, type BrowserContribution } from "./slots.ts";
import { WorkspaceApp } from "./workspace-app.tsx";

function renderUnavailable(host: Element, diagnostic: string): void {
  const box = element("div", undefined, "ui-unavailable");
  box.dataset.diagnostic = diagnostic;
  box.append(alert(t("interface-unavailable")));
  host.replaceChildren(box);
}

export interface BootHandle {
  readonly applyUpdate: (changed: readonly BrowserContribution[], removed?: SlotUpdate["removed"]) => void;
  readonly invalidateAccess: () => void;
}

export function boot(
  contributions: readonly BrowserContribution[],
  rootComponentId?: string | null,
  diagnostic?: string,
  buildSha?: string,
): BootHandle | undefined {
  const app = mount("#app");
  if (diagnostic) {
    renderUnavailable(app, diagnostic);
    return undefined;
  }
  try {
    const slots = loadSlots(contributions);
    if (!rootComponentId) {
      renderUnavailable(app, "Missing root UI component configuration");
      return undefined;
    }
    if (slots.components.get(rootComponentId)?.framework !== "react") {
      renderUnavailable(app, `Root component unavailable or unsupported: ${rootComponentId}`);
      return undefined;
    }
    const access = createVersionBus();
    const workspace = createElement(WorkspaceApp, {
      slots,
      access,
      rootComponentId,
      ...(buildSha ? { buildSha } : {}),
    });
    mountWorkspaceRoot(app, workspace);
    return liveHandle(slots, access.bump);
  } catch (err: unknown) {
    renderUnavailable(app, err instanceof Error ? err.message : "Workspace boot failed");
    return undefined;
  }
}

function liveHandle(slots: ReturnType<typeof loadSlots>, invalidateAccess: () => void): BootHandle {
  return {
    invalidateAccess,
    applyUpdate(changed, removed = []) {
      try {
        slots.update({ changed, removed });
      } catch {
        // Keep previously mounted working components on update failure.
      }
    },
  };
}
