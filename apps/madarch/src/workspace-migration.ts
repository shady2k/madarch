import type { RawWorkspaceRecord, WorkspaceNavigation } from "@madarch/contract-workspace-state";
import { TRACKER_PRESET } from "@madarch/plugin-tracker";

const legacyPreset = "dev-workspace";
const tracker = TRACKER_PRESET.id;
const trackerNavigation = TRACKER_PRESET.views.navigation;
const legacyPages = ["home", "catalog", "sources", "automations", "events", "settings"];
const legacyViews = ["task.list", "requirement.list", "adr.list", "diagram.list", "component.list", "service.list"];

function usesLegacyNavigation(navigation: WorkspaceNavigation): boolean {
  return (
    navigation.pages.length === legacyPages.length &&
    navigation.pages.every((page, index) => page === legacyPages[index]) &&
    navigation.views.length === legacyViews.length &&
    navigation.views.every(({ operation, view }, index) => view === "default" && operation === legacyViews[index])
  );
}

function migrateNavigation(navigation: WorkspaceNavigation | undefined) {
  return navigation && usesLegacyNavigation(navigation) ? { navigation: trackerNavigation } : {};
}

export function migrateWorkspace(record: RawWorkspaceRecord): RawWorkspaceRecord {
  if (record.template !== legacyPreset) return record;

  const replacePreset = (id: string) => (id === legacyPreset ? tracker : id);
  const selected = new Set(record.plugins.map(replacePreset));
  const disabled = new Set(record.disabledPlugins?.map(replacePreset));
  if (!disabled.has(tracker)) {
    // Legacy requirements still participate in the active entity model.
    const legacyDependencies = selected.has("requirement") ? ["feature", "goal"] : [];
    for (const id of [tracker, ...TRACKER_PRESET.pluginIds, ...legacyDependencies]) {
      if (!disabled.has(id)) selected.add(id);
    }
  }
  return {
    ...record,
    template: tracker,
    plugins: [...selected],
    ...(record.disabledPlugins ? { disabledPlugins: [...disabled] } : {}),
    ...migrateNavigation(record.navigation),
  };
}
