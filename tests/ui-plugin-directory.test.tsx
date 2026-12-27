import "./dom.ts";
import { expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import type {
  UiComponentContext,
  UiDependencyNode,
  UiPluginDirectoryProps,
  UiPluginSwitchProps,
} from "../packages/contracts/ui/src/index.ts";
import PluginDirectory from "../plugins/ui/plugin-directory/src/browser.tsx";
import { Details, readState, t } from "../plugins/ui/plugin-switch/src/details.tsx";
import { DirectoryFixture, directoryContext } from "./fixtures/plugin-directory/view.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function findButton(root: ParentNode, label: string): HTMLButtonElement {
  const button = [...root.querySelectorAll("button")].find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent) === label,
  );
  if (!button) throw new Error(`Missing button: ${label}`);
  return button;
}

function mountFixture(host: HTMLElement) {
  const root = createRoot(host);
  act(() => {
    root.render(
      <UiRuntimeContext.Provider value={directoryContext}>
        <DirectoryFixture />
      </UiRuntimeContext.Provider>,
    );
  });
  return root;
}

test("variant B has independent navigation and preserves data behind an explicit confirmation", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = mountFixture(host);
  try {
    expect(host.querySelector('a[href="#records"]')?.textContent).toBe("Sample type");
    const about = host.querySelector('a[href="#about"]');
    expect(about?.getAttribute("aria-label")).toBe("About Sample type");
    expect(about?.querySelector('[data-icon="info"]')).not.toBeNull();
    const control = findButton(host, "Sample type");
    expect(control.getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).not.toContain("Existing records and relationships are kept");
    act(() => {
      control.click();
    });
    expect(host.textContent.split("Existing records and relationships are kept").length - 1).toBe(1);
    act(() => {
      findButton(host, "Cancel").click();
    });
    expect(host.textContent).not.toContain("Existing records and relationships are kept");
    expect(document.activeElement).toBe(control);
    expect(control.getAttribute("aria-checked")).toBe("true");
    act(() => {
      control.click();
    });
    act(() => {
      findButton(host, "Disable").click();
    });
    const pending = findButton(host, "Sample type");
    expect(pending.disabled).toBe(true);
    expect(pending.getAttribute("aria-busy")).toBe("true");
    expect(pending.getAttribute("aria-checked")).toBe("true");
  } finally {
    act(() => {
      root.unmount();
    });
    host.remove();
  }
});

function dependencyContext(seen: UiDependencyNode[][]): UiComponentContext {
  return {
    ...directoryContext,
    hasReactComponent: (id) => id === "ui.dependency-view",
    component: ((id: string) => {
      if (id === "ui.dependency-view") {
        return (props: Record<string, unknown>) => {
          seen.push(props.nodes as UiDependencyNode[]);
          return null;
        };
      }
      return directoryContext.component(id);
    }) as UiComponentContext["component"],
  };
}

function switchProps(props: Partial<UiPluginSwitchProps>): UiPluginSwitchProps {
  return { label: "Sample plugin", state: { status: "enabled" }, onChange: () => {}, ...props };
}

function renderPlan(root: ReturnType<typeof createRoot>, context: UiComponentContext, props: UiPluginSwitchProps) {
  const details = readState(props);
  act(() => {
    root.render(
      <UiRuntimeContext.Provider value={context}>
        <Details id="plan" context={context} label={props.label} state={props.state} details={details} />
      </UiRuntimeContext.Provider>,
    );
  });
}

function unmount(root: ReturnType<typeof createRoot>, host: HTMLElement): void {
  act(() => {
    root.unmount();
  });
  host.remove();
}

test("dependency plan keeps plan messages, current states, and missing contracts", () => {
  const seen: UiDependencyNode[][] = [];
  const context = dependencyContext(seen);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    renderPlan(
      root,
      context,
      switchProps({
        dependents: { mode: "blocking", plugins: [{ id: "consumer", label: "Consumer", contracts: ["graph@1"] }] },
      }),
    );
    expect(host.textContent).toContain(t("disable-blocked"));
    expect(host.textContent).toContain("Consumer");
    expect(host.textContent).toContain(t("missing-contracts", { contracts: "graph@1" }));
    expect(host.textContent).toContain(t("disable-blocked-hint"));
    expect(seen).toHaveLength(0);
    renderPlan(
      root,
      context,
      switchProps({
        state: { status: "disabled" },
        dependenciesToEnable: [{ id: "graph", label: "Graph", contracts: ["store@1"] }],
      }),
    );
    expect(host.textContent).toContain(t("enable-dependencies"));
    const waiting = seen.at(-1) ?? [];
    expect(waiting.map((node) => [node.id, node.reason, node.status])).toEqual([
      ["selected", "selected", "pending"],
      ["graph", "dependency", "waiting"],
    ]);
    expect(waiting[1]?.summary).toBe(t("missing-contracts", { contracts: "store@1" }));
  } finally {
    unmount(root, host);
  }
});

test("required plugins and blocking dependents cannot be changed; other dependencies are visible before confirmation", () => {
  const host = document.createElement("div");
  const root = mountFixture(host);
  try {
    expect(findButton(host, "Core plugin").disabled).toBe(true);
    expect(host.textContent).toContain("Required by the workspace");
    expect(findButton(host, "Blocked plugin").disabled).toBe(true);
    expect(host.textContent).toContain("Cannot disable while these plugins are active");
    const blockedBadges = host.querySelectorAll('.ui-plugin-switch-panel[data-variant="blocked"] .ui-badge');
    expect(blockedBadges).toHaveLength(2);
    expect([...blockedBadges].every((badge) => badge.getAttribute("data-wrap") === "true")).toBe(true);
    expect(host.textContent).toContain("These dependencies will also be enabled");
    expect(host.textContent).toContain("Disabling affects these active plugins");
    act(() => {
      findButton(host, "Optional plugin").click();
    });
    expect(findButton(host, "Enable").disabled).toBe(false);
    act(() => {
      findButton(host, "Cancel").click();
    });
    act(() => {
      findButton(host, "Warning plugin").click();
    });
    expect(findButton(host, "Disable").disabled).toBe(false);
  } finally {
    act(() => {
      root.unmount();
    });
  }
});

test("table options hide info icons, remove permanent underlines, render all column headers, and defer blocking notices", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const changes: [string, boolean][] = [];
  let aboutClicked = false;
  try {
    act(() => {
      root.render(
        <UiRuntimeContext.Provider value={directoryContext}>
          <PluginDirectory
            context={directoryContext}
            props={{
              columns: { type: "Тип", description: "Описание", meta: "Записей", enabled: "Вкл." },
              hideAbout: true,
              plainLinks: true,
              detailsOnRequest: true,
              onChange: (id, enabled) => {
                changes.push([id, enabled]);
              },
              groups: [
                {
                  id: "catalog",
                  items: [
                    {
                      id: "dep-plugin",
                      label: "Dependent",
                      description: "Has active consumer",
                      href: "#records",
                      aboutHref: "#about",
                      state: { status: "enabled" },
                      dependents: { mode: "blocking", plugins: [{ id: "consumer", label: "Consumer" }] },
                      testId: "row-dep",
                    },
                    {
                      id: "about-only",
                      label: "About Link",
                      description: "Routed to type details only",
                      aboutHref: "#catalog?type=about-only",
                      testId: "row-about-link",
                    },
                    {
                      id: "inspect-only",
                      label: "Inspect Action",
                      description: "No route, callback only",
                      onAbout: () => {
                        aboutClicked = true;
                      },
                      testId: "row-inspect",
                    },
                  ],
                },
              ],
            }}
          />
        </UiRuntimeContext.Provider>,
      );
    });
    expect(host.textContent).toContain("Тип");
    expect(host.textContent).toContain("Описание");
    expect(host.textContent).toContain("Записей");
    expect(host.textContent).toContain("Вкл.");
    expect(host.querySelector('[data-icon="info"]')).toBeNull();
    const link = host.querySelector('a[href="#records"]');
    expect(link?.className).toContain("no-underline");
    const aboutLink = host.querySelector('[data-testid="row-about-link"] a[href="#catalog?type=about-only"]');
    expect(aboutLink).not.toBeNull();
    expect(aboutLink?.className).toContain("no-underline");
    const inspectBtn = host.querySelector<HTMLButtonElement>('[data-testid="row-inspect"] button');
    expect(inspectBtn).not.toBeNull();
    act(() => {
      inspectBtn?.click();
    });
    expect(aboutClicked).toBe(true);
    expect(host.textContent).not.toContain(t("disable-blocked"));
    const sw = findButton(host, "Dependent");
    expect(sw.disabled).toBe(false);
    expect(sw.getAttribute("aria-disabled")).toBe("true");
    act(() => {
      sw.click();
    });
    expect(host.textContent).toContain(t("disable-blocked"));
    expect(changes).toEqual([]);
  } finally {
    unmount(root, host);
  }
});

function mountDirectory(groups: UiPluginDirectoryProps["groups"]) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      <UiRuntimeContext.Provider value={directoryContext}>
        <PluginDirectory context={directoryContext} props={{ groups, onChange: () => {} }} />
      </UiRuntimeContext.Provider>,
    );
  });
  return { host, root };
}

test("forwards a custom retention explanation to the switch confirmation", () => {
  const { host, root } = mountDirectory([
    {
      id: "example",
      title: "Example plugins",
      items: [
        {
          id: "custom",
          label: "Custom type",
          state: { status: "enabled" },
          retainsRecords: true,
          retainedMessage: "Custom retention copy.",
        },
      ],
    },
  ]);
  try {
    act(() => {
      findButton(host, "Custom type").click();
    });
    expect(host.textContent).toContain("Custom retention copy.");
    expect(host.textContent).not.toContain("Existing records and relationships are kept");
  } finally {
    act(() => {
      root.unmount();
    });
    host.remove();
  }
});
