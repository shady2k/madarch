import "../plugins/renderer/mermaid/src/dom-init.ts";
import { expect, test } from "bun:test";
import type { UiChoiceMenuProps, UiReactComponentProps } from "../packages/contracts/ui/src/index.ts";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import LanguageSwitcher from "../plugins/ui/language-switcher/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function ChoiceMenu({ props }: UiReactComponentProps<UiChoiceMenuProps>) {
  return SharedReact.createElement(
    "select",
    {
      "aria-label": props?.label,
      value: props?.value,
      onChange: (event: { target: { value: string } }) => props?.onChange(event.target.value),
    },
    props?.options.map(({ value, label }) => SharedReact.createElement("option", { key: value, value }, label)),
  );
}

test("language switcher updates its label and persists the locale selected through the UI", async () => {
  const previousLang = document.documentElement.lang;
  const previousRuntime = localization();
  const previousLanguage = localStorage.getItem("madarch.language");
  localStorage.setItem("madarch.language", "en");
  try {
    await bootLocalization({});
    const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
    const slots = loadSlots([
      { ...react, componentId: "ui.language-switcher", url: "/ui/language.js", render: LanguageSwitcher },
      { ...react, componentId: "ui.choice-menu", url: "/ui/choice.js", render: ChoiceMenu },
    ]);
    let view: HTMLElement | undefined;
    await SharedReact.act(async () => {
      view = await slots.renderComponent(
        { componentId: "ui.language-switcher", instanceId: "test-language" },
        [],
        () => Promise.resolve({}),
        new AbortController().signal,
      );
      document.body.append(view);
    });
    const select = view?.querySelector("select");
    expect(select?.value).toBe("en");
    expect(select?.getAttribute("aria-label")).toBe("Interface language");
    await SharedReact.act(() => {
      if (!select) throw new Error("Language control missing");
      select.value = "ru";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(select?.getAttribute("aria-label")).toBe("Язык интерфейса");
    expect(document.documentElement.lang).toBe("ru");
    expect(localStorage.getItem("madarch.language")).toBe("ru");
  } finally {
    installLocalization(previousRuntime);
    document.documentElement.lang = previousLang;
    if (previousLanguage === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", previousLanguage);
  }
});
