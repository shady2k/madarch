import "./dom.ts";
import { expect, test } from "bun:test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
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

test("required plugins and blocking dependents cannot be changed; other dependencies are visible before confirmation", () => {
  const host = document.createElement("div");
  const root = mountFixture(host);
  try {
    expect(findButton(host, "Core plugin").disabled).toBe(true);
    expect(host.textContent).toContain("Required by the workspace");
    expect(findButton(host, "Blocked plugin").disabled).toBe(true);
    expect(host.textContent).toContain("Cannot disable while these plugins are active");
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
