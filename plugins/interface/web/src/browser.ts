import { t } from "./messages.ts";
import { createElement } from "react";
import { alert, element, mount } from "./dom-host.ts";
import { mountWorkspaceRoot } from "./react-mount.tsx";
import { loadSlots, type BrowserContribution } from "./slots.ts";
import { WorkspaceApp } from "./workspace-app.tsx";

function renderUnavailable(host: Element, diagnostic: string): void {
  const box = element("div", undefined, "ui-unavailable");
  box.dataset.diagnostic = diagnostic;
  box.append(alert(t("interface-unavailable")));
  host.replaceChildren(box);
}

export interface BootHandle {
  readonly applyUpdate: (changed: readonly BrowserContribution[]) => void;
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
    const entry = slots.components.get(rootComponentId);
    if (!entry || entry.framework !== "react") {
      renderUnavailable(app, `Root component unavailable or unsupported: ${rootComponentId}`);
      return undefined;
    }
    mountWorkspaceRoot(app, createElement(WorkspaceApp, { slots, rootComponentId, ...(buildSha ? { buildSha } : {}) }));
    return {
      applyUpdate(changed) {
        try {
          slots.update(changed);
        } catch {
          // Keep previously mounted working components on update failure.
        }
      },
    };
  } catch (err: unknown) {
    renderUnavailable(app, err instanceof Error ? err.message : "Workspace boot failed");
    return undefined;
  }
}
