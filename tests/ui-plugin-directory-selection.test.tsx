import "./dom.ts";
import { expect, test } from "bun:test";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { UiComponentContext, UiPluginDirectoryProps } from "../packages/contracts/ui/src/index.ts";
import { createComponentLookup, UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import Icon from "../plugins/ui/icon/src/browser.tsx";
import Input from "../plugins/ui/input/src/browser.tsx";
import PluginDirectory from "../plugins/ui/plugin-directory/src/browser.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function TestInput(wp: Parameters<typeof Input>[0]) {
  const { onChange, ...rest } = (wp.props ?? {}) as Record<string, unknown>;
  if (rest.type === "checkbox") return Input(wp);
  return Input({ ...wp, props: { ...rest, onInput: onChange } as NonNullable<Parameters<typeof Input>[0]["props"]> });
}
const lookup = createComponentLookup(
  new Map([
    ["ui.button", { render: Button, framework: "react" as const }],
    ["ui.card", { render: Card, framework: "react" as const }],
    ["ui.icon", { render: Icon, framework: "react" as const }],
    ["ui.input", { render: TestInput, framework: "react" as const }],
  ]),
);
const context: UiComponentContext = {
  component: lookup,
  instanceId: "selection",
  componentId: "ui.plugin-directory",
  operations: [],
  invoke: () => Promise.resolve({}),
  signal: new AbortController().signal,
  renderBlock: () => document.createElement("div"),
  renderComponent: () => Promise.resolve(document.createElement("div")),
};
const groups: UiPluginDirectoryProps["groups"] = [
  {
    id: "core",
    title: "Core types",
    items: [
      {
        id: "alpha",
        label: "Alpha type",
        description: "Alpha description",
        onAbout: (trigger) => {
          trigger.focus();
        },
      },
      { id: "beta", label: "Beta type", description: "Beta description" },
    ],
  },
  { id: "extra", title: "Extra types", items: [{ id: "gamma", label: "Gamma type" }] },
];

function SelectionFixture({ disabled = false, initial = [] }: { disabled?: boolean; initial?: string[] }) {
  const [selected, setSelected] = useState<string[]>(initial);
  return (
    <PluginDirectory
      context={context}
      props={{
        mode: "selection",
        disabled,
        groups,
        selected,
        onToggle: (id) => {
          setSelected((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]));
        },
        onSelectAll: (ids) => {
          setSelected((current) => [...new Set([...current, ...ids])]);
        },
        onSelectGroup: (ids, select) => {
          setSelected((current) =>
            select ? [...new Set([...current, ...ids])] : current.filter((id) => !ids.includes(id)),
          );
        },
        onClearSelection: () => {
          setSelected([]);
        },
      }}
    />
  );
}

function setValue(input: HTMLInputElement, value: string) {
  act(() => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function findButton(host: HTMLElement, label: string) {
  const button = [...host.querySelectorAll("button")].find((b) => b.textContent === label);
  expect(button).toBeDefined();
  return button;
}
function renderSelection(props: { disabled?: boolean; initial?: string[] } = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      <UiRuntimeContext.Provider value={context}>
        <SelectionFixture {...props} />
      </UiRuntimeContext.Provider>,
    );
  });
  return { host, root };
}
const groupBox = (host: HTMLElement, id: string) =>
  host.querySelector<HTMLInputElement>(`[data-testid="plugin-directory-group-${id}"]`);
function clickBox(box: HTMLElement | null) {
  act(() => {
    box?.click();
  });
}
function withSelection(props: { disabled?: boolean; initial?: string[] }, check: (host: HTMLElement) => void) {
  const { host, root } = renderSelection(props);
  try {
    check(host);
  } finally {
    act(() => {
      root.unmount();
    });
    host.remove();
  }
}
function checkSearchAndSelectAll(host: HTMLElement) {
  const search = host.querySelector<HTMLInputElement>('input[type="search"]');
  expect(search?.getAttribute("placeholder")).toBe("Search types");
  if (search) setValue(search, "alpha");
  expect(host.textContent).toContain("Alpha type");
  expect(host.textContent).not.toContain("Beta type");
  const selectAll = findButton(host, "Select all");
  act(() => {
    selectAll?.click();
  });
  expect(host.textContent).toContain("1 of 3 selected");
  if (search) setValue(search, "");
  return search;
}
function checkToggles(host: HTMLElement) {
  const alpha = host.querySelector<HTMLInputElement>('input[aria-label="Alpha type"]');
  expect(alpha?.checked).toBe(true);
  act(() => {
    alpha?.click();
  });
  expect(host.textContent).toContain("0 of 3 selected");
  const boxes = [
    ...host.querySelectorAll<HTMLInputElement>('li[data-testid^="plugin-directory-item-"] input[type="checkbox"]'),
  ];
  act(() => {
    boxes.forEach((box) => {
      box.click();
    });
  });
  expect(host.textContent).toContain("3 of 3 selected");
  const clear = findButton(host, "Clear selection");
  act(() => {
    clear?.click();
  });
  expect(host.textContent).toContain("0 of 3 selected");
}
function checkAbout(host: HTMLElement) {
  const about = host.querySelector<HTMLButtonElement>('button[aria-label="About Alpha type"]');
  expect(about?.querySelector('[data-icon="info"]')).not.toBeNull();
  act(() => {
    about?.click();
  });
  expect(document.activeElement).toBe(about);
}
test("selection mode searches, counts, selects all, clears, and toggles without filling on last uncheck", () => {
  withSelection({}, (host) => {
    expect(host.textContent).toContain("0 of 3 selected");
    expect(host.textContent).toContain("Core types");
    checkSearchAndSelectAll(host);
    checkToggles(host);
    checkAbout(host);
  });
});
test("selection mode selects and clears a whole group with an indeterminate state", () => {
  withSelection({}, (host) => {
    const core = groupBox(host, "core");
    const extra = groupBox(host, "extra");
    expect(core?.checked).toBe(false);
    expect(core?.indeterminate).toBe(false);
    clickBox(core);
    expect(host.textContent).toContain("2 of 3 selected");
    expect(core?.checked).toBe(true);
    expect(extra?.checked).toBe(false);
    clickBox(host.querySelector<HTMLInputElement>('input[aria-label="Alpha type"]'));
    expect(host.textContent).toContain("1 of 3 selected");
    expect(core?.checked).toBe(false);
    expect(core?.indeterminate).toBe(true);
  });
});
test("selection mode applies group selection to the search-filtered items", () => {
  withSelection({ initial: ["beta"] }, (host) => {
    expect(groupBox(host, "core")?.indeterminate).toBe(true);
    const search = host.querySelector<HTMLInputElement>('input[type="search"]');
    if (search) setValue(search, "alpha");
    expect(host.textContent).not.toContain("Beta type");
    const filtered = groupBox(host, "core");
    expect(filtered?.checked).toBe(false);
    expect(filtered?.indeterminate).toBe(false);
    clickBox(filtered);
    expect(host.textContent).toContain("2 of 3 selected");
    clickBox(filtered);
    expect(host.textContent).toContain("1 of 3 selected");
    if (search) setValue(search, "");
    expect(host.textContent).toContain("Beta type");
    expect(groupBox(host, "core")?.indeterminate).toBe(true);
  });
});
test("selection mode passes disabled to search, actions, and type toggles", () => {
  withSelection({ disabled: true, initial: ["alpha"] }, (host) => {
    const search = host.querySelector<HTMLInputElement>('input[type="search"]');
    const alpha = host.querySelector<HTMLInputElement>('input[aria-label="Alpha type"]');
    const group = groupBox(host, "core");
    const selectAll = findButton(host, "Select all");
    const clear = findButton(host, "Clear selection");
    expect(search?.disabled).toBe(true);
    expect(alpha?.disabled).toBe(true);
    expect(group?.disabled).toBe(true);
    expect(selectAll?.disabled).toBe(true);
    expect(clear?.disabled).toBe(true);
    act(() => {
      alpha?.click();
    });
    expect(host.textContent).toContain("1 of 3 selected");
  });
});
