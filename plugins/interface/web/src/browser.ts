import { bindEvents } from "./event-client.ts";
import { t } from "./messages.ts";
import { createElement } from "react";
import { alert, element, mount } from "./dom-host.ts";
import { mountWorkspaceRoot } from "./react-mount.tsx";
import { createVersionBus } from "./react-registry.tsx";
import type { SlotUpdate } from "./slot-update.ts";
import { loadSlots, type BrowserContribution } from "./slots.ts";
import { WorkspaceApp } from "./workspace-app.tsx";
import { OAuthConsentRoot, OwnerLoginRoot } from "./oauth-consent.tsx";

function renderUnavailable(host: Element, diagnostic: string): void {
  const box = element("div", undefined, "ui-unavailable");
  box.dataset.diagnostic = diagnostic;
  box.append(alert(t("interface-unavailable")));
  host.replaceChildren(box);
}

export interface BootHandle {
  readonly bindEvents: typeof bindEvents;
  readonly applyUpdate: (changed: readonly BrowserContribution[], removed?: SlotUpdate["removed"]) => void;
  readonly invalidateAccess: () => void;
  readonly whenReady?: Promise<boolean>;
}

function mountConsent(
  app: Element,
  slots: ReturnType<typeof loadSlots>,
  access: ReturnType<typeof createVersionBus>,
): BootHandle {
  mountWorkspaceRoot(app, createElement(OAuthConsentRoot, { slots }));
  return liveHandle(slots, access.bump, Promise.resolve(false));
}

function mountWorkspace(
  app: Element,
  slots: ReturnType<typeof loadSlots>,
  access: ReturnType<typeof createVersionBus>,
  rootComponentId: string,
  buildSha: string | undefined,
): Promise<boolean> | undefined {
  const workspace = createElement(WorkspaceApp, {
    slots,
    access,
    rootComponentId,
    ...(buildSha ? { buildSha } : {}),
  });
  if (!document.querySelector('meta[name="madarch-owner-session"]')) {
    mountWorkspaceRoot(app, workspace);
    return undefined;
  }
  return fetch("/api/auth/local")
    .then(async (response) =>
      response.ok
        ? ((await response.json()) as { authenticated?: boolean; configured?: boolean; requiresSecret?: boolean })
        : null,
    )
    .catch(() => null)
    .then((state) => {
      const authenticated = state?.authenticated === true;
      mountWorkspaceRoot(
        app,
        authenticated
          ? workspace
          : createElement(OwnerLoginRoot, {
              slots,
              configured: state?.configured === true,
              requiresSecret: state?.requiresSecret !== false,
              ...(buildSha ? { buildSha } : {}),
            }),
      );
      return authenticated;
    });
}

function rootProblem(slots: ReturnType<typeof loadSlots>, rootComponentId: string): string | undefined {
  if (slots.components.get(rootComponentId)?.framework !== "react")
    return `Root component unavailable or unsupported: ${rootComponentId}`;
  return undefined;
}

export function boot(
  contributions: readonly BrowserContribution[],
  rootComponentId?: string | null,
  diagnostic?: string,
  buildSha?: string,
): BootHandle | undefined {
  const app = mount("#app");
  const oauthConsent = location.pathname === "/oauth/authorize";
  if (diagnostic && !oauthConsent) {
    renderUnavailable(app, diagnostic);
    return undefined;
  }
  try {
    const slots = loadSlots(contributions);
    const access = createVersionBus();
    if (oauthConsent) return mountConsent(app, slots, access);
    if (!rootComponentId) {
      renderUnavailable(app, "Missing root UI component configuration");
      return undefined;
    }
    const problem = rootProblem(slots, rootComponentId);
    if (problem) {
      renderUnavailable(app, problem);
      return undefined;
    }
    const whenReady = mountWorkspace(app, slots, access, rootComponentId, buildSha);
    return liveHandle(slots, access.bump, whenReady);
  } catch (err: unknown) {
    renderUnavailable(app, err instanceof Error ? err.message : "Workspace boot failed");
    return undefined;
  }
}

function liveHandle(
  slots: ReturnType<typeof loadSlots>,
  invalidateAccess: () => void,
  whenReady?: Promise<boolean>,
): BootHandle {
  return {
    bindEvents,
    invalidateAccess,
    ...(whenReady ? { whenReady } : {}),
    applyUpdate(changed, removed = []) {
      try {
        slots.update({ changed, removed });
      } catch {
        // Keep previously mounted working components on update failure.
      }
    },
  };
}

export { deferReactComponent } from "./react-registry.tsx";
