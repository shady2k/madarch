import { templateConfigureOperation } from "@madarch/contract-workspace-state";
import { useEffect, useState } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export type SettingsSectionId = "interface" | "space" | "navigation" | "pairing" | "plugins" | "catalogs" | "ai-agent";
export type SettingsGroupId = "personal" | "admin";

export interface SettingsSectionMeta {
  readonly id: SettingsSectionId;
  readonly group: SettingsGroupId;
  readonly icon: string;
  readonly label: () => string;
  readonly description: () => string;
}

export const SETTINGS_SECTIONS: readonly SettingsSectionMeta[] = [
  {
    id: "interface",
    group: "personal",
    icon: "sliders-horizontal",
    label: () => t("interface"),
    description: () => t("section-interface-desc"),
  },
  {
    id: "ai-agent",
    group: "admin",
    icon: "bot",
    label: () => t("ai-agent"),
    description: () => t("ai-agent-desc"),
  },
  {
    id: "space",
    group: "admin",
    icon: "building-2",
    label: () => t("space"),
    description: () => t("section-space-desc"),
  },
  {
    id: "navigation",
    group: "admin",
    icon: "compass",
    label: () => t("section-navigation"),
    description: () => t("section-navigation-desc"),
  },
  {
    id: "pairing",
    group: "admin",
    icon: "plug",
    label: () => t("section-pairing"),
    description: () => t("section-pairing-desc"),
  },
  {
    id: "plugins",
    group: "admin",
    icon: "puzzle",
    label: () => t("section-plugins"),
    description: () => t("section-plugins-desc"),
  },
  {
    id: "catalogs",
    group: "admin",
    icon: "package",
    label: () => t("catalogs"),
    description: () => t("section-catalogs-desc"),
  },
];

const SECTION_IDS = new Set<string>(SETTINGS_SECTIONS.map((s) => s.id));

const ADMIN_OPS = new Set<string>([
  "workspace.update-settings",
  "workspace.rename",
  "workspace.delete",
  templateConfigureOperation.name,
  "pairing.approve",
  "pairing.reject",
  "pairing.clients",
  "pairing.revoke",
  "auth.pairing.approve",
  "auth.pairing.reject",
  "auth.tokens.list",
  "auth.tokens.revoke",
]);

export function canAccessAdmin(operations: UiComponentContext["operations"]): boolean {
  return operations.some(({ name }) => ADMIN_OPS.has(name));
}

export function visibleSections(operations: UiComponentContext["operations"]): readonly SettingsSectionMeta[] {
  const admin = canAccessAdmin(operations);
  return admin ? SETTINGS_SECTIONS : SETTINGS_SECTIONS.filter((s) => s.group === "personal");
}

export function sectionHref(id: SettingsSectionId): string {
  return `#settings?section=${id}`;
}

export function isAdminSection(id: SettingsSectionId): boolean {
  return SETTINGS_SECTIONS.some((s) => s.id === id && s.group === "admin");
}

export function readSettingsRoute(): SettingsSectionId | undefined {
  const hash = typeof location === "undefined" ? "" : location.hash;
  const [, query] = hash.split("?");
  if (!query) return undefined;
  const params = new URLSearchParams(query);
  const rawSection = params.get("section");
  if (rawSection && SECTION_IDS.has(rawSection)) return rawSection as SettingsSectionId;
  const rawTab = params.get("tab");
  if (rawTab === "admin") return "space";
  if (rawTab === "personal") return "interface";
  return undefined;
}

export function useSettingsSection(operations: UiComponentContext["operations"]): {
  readonly explicit: SettingsSectionId | undefined;
  readonly active: SettingsSectionId;
  readonly adminAllowed: boolean;
} {
  const [explicit, setExplicit] = useState<SettingsSectionId | undefined>(readSettingsRoute);
  useEffect(() => {
    const sync = () => {
      setExplicit(readSettingsRoute());
    };
    window.addEventListener("hashchange", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
    };
  }, []);
  const adminAllowed = canAccessAdmin(operations);
  const resolved: SettingsSectionId = explicit ?? "interface";
  const active: SettingsSectionId = isAdminSection(resolved) && !adminAllowed ? "interface" : resolved;
  const safeExplicit = explicit && isAdminSection(explicit) && !adminAllowed ? "interface" : explicit;
  return { explicit: safeExplicit, active, adminAllowed };
}
