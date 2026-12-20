import { useEffect, useState } from "react";
import type { UiShellLabels } from "@madarch/contract-ui";

export type ResolvedShellLabels = Readonly<Required<UiShellLabels>>;
type ShellLocale = "en" | "ru";

const SHELL_STRINGS: Record<ShellLocale, ResolvedShellLabels> = {
  en: {
    openNavigation: "Open navigation",
    showSidebar: "Show sidebar",
    hideSidebar: "Hide sidebar",
    documentNavigation: "Document navigation",
    pages: "Pages",
    navigation: "Navigation",
    mobileNavigation: "Mobile navigation",
    closeNavigation: "Close",
    space: "Space",
    allSpaces: "All spaces",
    refresh: "Refresh",
    switchTheme: "Switch color theme",
    search: "Search",
    searchPlaceholder: "Search…",
  },
  ru: {
    openNavigation: "Открыть навигацию",
    showSidebar: "Показать боковую панель",
    hideSidebar: "Скрыть боковую панель",
    documentNavigation: "Навигация по документам",
    pages: "Страницы",
    navigation: "Навигация",
    mobileNavigation: "Мобильная навигация",
    closeNavigation: "Закрыть",
    space: "Пространство",
    allSpaces: "Все пространства",
    refresh: "Обновить",
    switchTheme: "Переключить цветовую тему",
    search: "Поиск",
    searchPlaceholder: "Поиск…",
  },
};

function normalizeLocale(raw?: string): ShellLocale {
  return raw?.trim().toLowerCase().startsWith("ru") ? "ru" : "en";
}

function readDocumentLocale(): ShellLocale {
  if (typeof document === "undefined") return "en";
  return normalizeLocale(document.documentElement.lang);
}

export function useShellLabels(locale?: string, overrides?: UiShellLabels): ResolvedShellLabels {
  const [docLocale, setDocLocale] = useState<ShellLocale>(() => readDocumentLocale());

  useEffect(() => {
    if (locale !== undefined || typeof document === "undefined") return;
    const sync = () => {
      setDocLocale(readDocumentLocale());
    };
    sync();
    const observer =
      typeof MutationObserver === "function"
        ? new MutationObserver(() => {
            sync();
          })
        : undefined;
    observer?.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
    window.addEventListener("languagechange", sync);
    return () => {
      observer?.disconnect();
      window.removeEventListener("languagechange", sync);
    };
  }, [locale]);

  const active = locale !== undefined ? normalizeLocale(locale) : docLocale;
  const base = SHELL_STRINGS[active];
  return overrides ? { ...base, ...overrides } : base;
}
