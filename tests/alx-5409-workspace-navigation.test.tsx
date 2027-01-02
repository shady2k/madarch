import "./dom.ts";
import { expect, test } from "bun:test";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { installLocalization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type {
  UiComponentContext,
  UiWorkspaceNavigationProps,
  UiWorkspaceNavigationViewOption,
  WorkspaceNavigation,
} from "../packages/contracts/ui/src/index.ts";
import { createComponentLookup, UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { buildNavigationOptions } from "../plugins/page/settings/src/navigation-options.ts";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import WorkspaceNavigationPlugin from "../plugins/ui/workspace-navigation/src/browser.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let language: "ru" | "en" = "ru";
const i18n: Localization = {
  language: () => language,
  languages: () => ["ru", "en"],
  select: () => undefined,
  subscribe: () => () => undefined,
  translate: (_ns, dicts, key, vals) =>
    (dicts[language]?.[key] ?? dicts.en?.[key] ?? key).replace(/{{\s*([\w-]+)\s*}}/g, (m, k: string) =>
      vals && Object.hasOwn(vals, k) ? String(vals[k]) : m,
    ),
};

const lookup = createComponentLookup(
  new Map([
    ["ui.alert", { render: AlertPlugin, framework: "react" }],
    ["ui.button", { render: ButtonPlugin, framework: "react" }],
    ["ui.card", { render: CardPlugin, framework: "react" }],
    ["ui.icon", { render: IconPlugin, framework: "react" }],
  ]),
);

const context: UiComponentContext = {
  instanceId: "navigation-fixture",
  componentId: "page.settings",
  operations: [],
  invoke: () => Promise.resolve({}),
  signal: new AbortController().signal,
  renderBlock: () => document.createElement("div"),
  renderComponent: () => Promise.resolve(document.createElement("div")),
  component: lookup,
};

const PAGES = [
  { id: "home", label: "Главная", icon: "home", section: "top" as const },
  { id: "catalog", label: "Каталог сущностей", icon: "file-text", section: "top" as const },
  { id: "settings", label: "Настройки", icon: "file-text", section: "bottom" as const },
  { id: "events", label: "События", icon: "scroll-text", section: "top" as const },
];

const TASK_VIEWS: readonly UiWorkspaceNavigationViewOption[] = [
  { operation: "task.list", view: "default", label: "Задачи" },
  { operation: "task.list", view: "board", label: "Доска задач", group: "Задачи" },
];
const BOARD_VIEW = TASK_VIEWS[1] as UiWorkspaceNavigationViewOption;

const INITIAL: WorkspaceNavigation = {
  pages: ["home", "catalog"],
  views: [{ operation: "task.list", view: "default" }],
};

interface HarnessProps {
  readonly pinnedViews?: readonly UiWorkspaceNavigationViewOption[];
  readonly counts?: ReadonlyMap<string, number>;
  readonly disabled?: boolean;
  readonly saving?: boolean;
  readonly status?: UiWorkspaceNavigationProps["status"];
  readonly onChange?: (next: WorkspaceNavigation) => void;
  readonly onSave?: () => void;
  readonly onReset?: () => void;
}

function Harness(props: HarnessProps) {
  const [value, setValue] = useState<WorkspaceNavigation>(INITIAL);
  const dirty = JSON.stringify(value) !== JSON.stringify(INITIAL);
  return (
    <WorkspaceNavigationPlugin
      context={context}
      props={{
        pages: PAGES,
        views: TASK_VIEWS,
        value,
        pinnedViews: props.pinnedViews ?? [],
        ...(props.counts ? { counts: props.counts } : {}),
        ...(props.disabled ? { disabled: true } : {}),
        ...(props.saving ? { saving: true } : {}),
        ...(props.status ? { status: props.status } : {}),
        dirty,
        onChange: (next) => {
          setValue(next);
          props.onChange?.(next);
        },
        onSave: props.onSave ?? (() => undefined),
        onReset: props.onReset ?? (() => undefined),
      }}
    />
  );
}

function mount(props: HarnessProps = {}) {
  installLocalization(i18n);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const render = (next: HarnessProps = props) => {
    act(() => {
      root.render(
        <UiRuntimeContext.Provider value={context}>
          <Harness {...next} />
        </UiRuntimeContext.Provider>,
      );
    });
  };
  render();
  return {
    host,
    rerender: render,
    stop: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
      installLocalization(undefined);
    },
  };
}

function byText(root: ParentNode, text: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent.trim() === text,
  );
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
}

function optionButton(root: ParentNode, label: string): HTMLButtonElement {
  const buttons = [...root.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")];
  const found =
    buttons.find((button) => button.textContent.trim() === label) ??
    buttons.find((button) => button.textContent.trim().startsWith(label));
  if (!found) throw new Error(`Missing option: ${label}`);
  return found;
}

function byLabel(root: ParentNode, label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.getAttribute("aria-label") === label,
  );
  if (!found) throw new Error(`Missing labelled button: ${label}`);
  return found;
}

test("renders one shared editor with desktop and phone previews including personal pins", () => {
  language = "ru";
  const view = mount({ pinnedViews: [BOARD_VIEW] });
  try {
    expect(view.host.querySelectorAll('[data-testid="workspace-navigation"]').length).toBe(1);
    const preview = view.host.querySelector('[data-testid="workspace-navigation-preview"]');
    expect(preview).not.toBeNull();
    expect(view.host.textContent).toContain("Страницы");
    expect(view.host.textContent).toContain("Представления коллекций");
    expect(view.host.textContent).toContain("Предпросмотр меню");
    expect(preview?.textContent).toContain("1440 px — настольный экран");
    expect(preview?.textContent).toContain("390 px — телефон");
    expect(preview?.querySelector('[data-variant="soft"]')).not.toBeNull();
    expect(preview?.querySelector('[data-icon="menu"]')).not.toBeNull();
    expect(preview?.querySelector('[aria-label="Закреплено лично"]')).not.toBeNull();
    expect(preview?.textContent).toContain("Доска задач");
  } finally {
    view.stop();
  }
});

test("edits pages with ordering and disabled boundary controls", () => {
  language = "ru";
  let last: WorkspaceNavigation | undefined;
  const view = mount({
    onChange: (next) => {
      last = next;
    },
  });
  try {
    const settings = optionButton(view.host, "Настройки");
    expect(settings.getAttribute("aria-pressed")).toBe("false");
    act(() => {
      settings.click();
    });
    expect(last?.pages).toEqual(["home", "catalog", "settings"]);
    expect(optionButton(view.host, "Настройки").getAttribute("aria-pressed")).toBe("true");
    expect(byLabel(view.host, "Выше: Главная").disabled).toBe(true);
    expect(byLabel(view.host, "Ниже: Главная").disabled).toBe(false);
    act(() => {
      byLabel(view.host, "Ниже: Главная").click();
    });
    expect(last?.pages).toEqual(["catalog", "home", "settings"]);
    act(() => {
      byLabel(view.host, "Выше: Главная").click();
    });
    expect(last?.pages).toEqual(["home", "catalog", "settings"]);
    expect(byLabel(view.host, "Ниже: Настройки").disabled).toBe(true);
  } finally {
    view.stop();
  }
});

test("edits collection views with ordering and toggling", () => {
  language = "ru";
  let last: WorkspaceNavigation | undefined;
  const view = mount({
    onChange: (next) => {
      last = next;
    },
  });
  try {
    act(() => {
      optionButton(view.host, "Доска задач").click();
    });
    expect(last?.views).toEqual([
      { operation: "task.list", view: "default" },
      { operation: "task.list", view: "board" },
    ]);
    act(() => {
      byLabel(view.host, "Выше: Доска задач").click();
    });
    expect(last?.views.map((entry) => entry.view)).toEqual(["board", "default"]);
    act(() => {
      optionButton(view.host, "Задачи").click();
    });
    expect(last?.views.map((entry) => entry.view)).toEqual(["board"]);
  } finally {
    view.stop();
  }
});

test("shows save, reset, saving, readonly and status states", () => {
  language = "ru";
  let saves = 0;
  let resets = 0;
  const view = mount({
    onSave: () => {
      saves += 1;
    },
    onReset: () => {
      resets += 1;
    },
  });
  try {
    expect(byText(view.host, "Сохранить").disabled).toBe(true);
    expect(byText(view.host, "Отменить изменения").disabled).toBe(true);
    act(() => {
      optionButton(view.host, "Настройки").click();
    });
    expect(byText(view.host, "Сохранить").disabled).toBe(false);
    act(() => {
      byText(view.host, "Сохранить").click();
      byText(view.host, "Отменить изменения").click();
    });
    expect([saves, resets]).toEqual([1, 1]);
    view.rerender({ saving: true, status: { tone: "error", message: "Не удалось" } });
    expect(byText(view.host, "Сохранение…").disabled).toBe(true);
    expect(optionButton(view.host, "События").disabled).toBe(true);
    expect(byLabel(view.host, "Выше: Настройки").disabled).toBe(true);
    expect(view.host.querySelector('[role="alert"]')?.getAttribute("data-variant")).toBe("problem");
    expect(view.host.querySelector('[role="alert"]')?.textContent).toContain("Не удалось");
    view.rerender({ disabled: true });
    expect(view.host.textContent).toContain("Изменение навигации недоступно в этой сессии.");
    expect(optionButton(view.host, "Настройки").disabled).toBe(true);
    expect([...view.host.querySelectorAll("button")].some((b) => b.textContent.trim() === "Сохранить")).toBe(false);
  } finally {
    view.stop();
  }
});

test("preview shares availability and ordering rules with the sidebar", () => {
  language = "ru";
  const counts = new Map([["task.list", 0]]);
  const view = mount({ counts, pinnedViews: [] });
  try {
    const preview = (): Element => {
      const node = view.host.querySelector('[data-testid="workspace-navigation-preview"]');
      if (!node) throw new Error("Missing preview");
      return node;
    };
    expect(preview().textContent).not.toContain("Задачи");
    expect(preview().textContent).not.toContain("Доска задач");
    act(() => {
      byLabel(view.host, "Ниже: Главная").click();
    });
    expect(preview().textContent.indexOf("Каталог сущностей")).toBeLessThan(preview().textContent.indexOf("Главная"));
    view.rerender({ counts, pinnedViews: [BOARD_VIEW] });
    expect(preview().textContent).toContain("Доска задач");
    expect(preview().textContent).not.toContain("Задачи");
    view.rerender({ counts: new Map([["task.list", 2]]), pinnedViews: [] });
    expect(preview().textContent).toContain("Задачи");
    expect(preview().textContent).not.toContain("Доска задач");
  } finally {
    view.stop();
  }
});

test("renders English labels and status when the interface language is English", () => {
  language = "en";
  const view = mount({
    status: { tone: "success", message: "Navigation settings saved." },
    pinnedViews: [BOARD_VIEW],
  });
  try {
    expect(view.host.textContent).toContain("Pages");
    expect(view.host.textContent).toContain("Collection views");
    expect(view.host.textContent).toContain("Menu preview");
    expect(view.host.textContent).toContain("1440 px — desktop");
    expect(view.host.textContent).toContain("390 px — phone");
    expect(view.host.querySelector('[aria-label="Pinned personally"]')).not.toBeNull();
    expect(view.host.querySelector('[role="alert"]')?.getAttribute("data-variant")).toBe("default");
    expect(byText(view.host, "Save").disabled).toBe(true);
  } finally {
    view.stop();
  }
});

test("uses a localized label for a saved view whose operation is unavailable", () => {
  language = "ru";
  installLocalization(i18n);
  try {
    const view = { operation: "product.list", view: "default" };
    const options = buildNavigationOptions(context, { pages: [], views: [view] });
    expect(options.views).toEqual([{ ...view, label: "Недоступное представление" }]);
  } finally {
    installLocalization(undefined);
  }
});
