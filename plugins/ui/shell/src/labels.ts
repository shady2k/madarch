import { t } from "./messages.ts";
import type { UiShellLabels } from "@madarch/contract-ui";

export type ResolvedShellLabels = Readonly<Required<UiShellLabels>>;

export function shellLabels(overrides?: UiShellLabels): ResolvedShellLabels {
  return {
    openNavigation: t("openNavigation"),
    showSidebar: t("showSidebar"),
    hideSidebar: t("hideSidebar"),
    documentNavigation: t("documentNavigation"),
    pages: t("pages"),
    navigation: t("navigation"),
    mobileNavigation: t("mobileNavigation"),
    closeNavigation: t("closeNavigation"),
    space: t("space"),
    allSpaces: t("allSpaces"),
    refresh: t("refresh"),
    switchTheme: t("switchTheme"),
    search: t("search"),
    searchPlaceholder: t("searchPlaceholder"),
    ...overrides,
  };
}
