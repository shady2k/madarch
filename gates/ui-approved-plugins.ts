// Protected by G5/trust-contour. Any new plugins/ui/<id> package or slot: "component"
// registration requires owner + Architect approval before updating this registry.
export const APPROVED_UI_PLUGINS: Readonly<Record<string, readonly string[]>> = {
  "plugins/ui/toast": ["ui.toast"],
  "plugins/ui/alert": ["ui.alert"],
  "plugins/ui/badge": ["ui.badge"],
  "plugins/ui/breadcrumb": ["ui.breadcrumb"],
  "plugins/ui/button": ["ui.button"],
  "plugins/ui/card": ["ui.card"],
  "plugins/ui/charts": ["ui.charts"],
  "plugins/ui/choice-menu": ["ui.choice-menu"],
  "plugins/ui/collection-view": ["ui.collection-view"],
  "plugins/ui/definition-list": ["ui.definition-list"],
  "plugins/ui/diagram-frame": ["ui.diagram-frame"],
  "plugins/ui/dialog": ["ui.dialog"],
  "plugins/ui/disclosure": ["ui.disclosure"],
  "plugins/ui/evidence-panel": ["ui.evidence-panel"],
  "plugins/ui/file-card": ["ui.file-card"],
  "plugins/ui/filter-bar": ["ui.filter-bar"],
  "plugins/ui/form": ["ui.form", "ui.field-label", "ui.form-actions", "ui.form-layout", "ui.form-field"],
  "plugins/ui/icon": ["ui.icon"],
  "plugins/ui/input": ["ui.input"],
  "plugins/ui/language-switcher": ["ui.language-switcher"],
  "plugins/ui/log-viewer": ["ui.log-viewer"],
  "plugins/ui/master-detail": ["ui.master-detail"],
  "plugins/ui/page-header": ["ui.page-header"],
  "plugins/ui/plugin-directory": ["ui.plugin-directory"],
  "plugins/ui/plugin-switch": ["ui.plugin-switch"],
  "plugins/ui/provenance-badge": ["ui.provenance-badge"],
  "plugins/ui/reading-content": ["ui.reading-content"],
  "plugins/ui/relations": ["ui.relations"],
  "plugins/ui/search": ["ui.search"],
  "plugins/ui/sequence-view": ["ui.sequence-view"],
  "plugins/ui/sheet": ["ui.sheet"],
  "plugins/ui/shell": ["ui.shell"],
  "plugins/ui/skeleton": ["ui.skeleton"],
  "plugins/ui/space-switcher": ["ui.space-switcher"],
  "plugins/ui/statement-link": ["ui.statement-link"],
  "plugins/ui/table": ["ui.table"],
  "plugins/ui/tabs": ["ui.tabs"],
  "plugins/ui/textarea": ["ui.textarea"],
  "plugins/ui/theme-default": [],
  "plugins/ui/view-inspector": ["ui.view-inspector"],
  "plugins/ui/view-options": ["ui.view-options"],
  "plugins/ui/view-selector": ["ui.view-selector"],
  "plugins/ui/view-tools": ["ui.view-tools"],
  "plugins/ui/workspace-navigation": ["ui.workspace-navigation"],
};

const APPROVED_SURFACE_COMPONENTS: Readonly<Record<string, readonly string[]>> = {
  "plugins/entity/milestone": ["entity.milestone.work"],
  "plugins/entity/person": ["entity.person.tasks"],
  "plugins/entity/task": ["entity.task.move-stage"],
  "plugins/nav/sidebar": ["nav.sidebar", "nav.sidebar.pin"],
  "plugins/page/automations": ["page.automations"],
  "plugins/page/catalog": ["page.catalog"],
  "plugins/page/home": ["page.home"],
  "plugins/page/logs": ["page.logs", "page.events"],
  "plugins/page/object": ["page.object"],
  "plugins/page/onboarding": ["page.onboarding"],
  "plugins/page/settings": ["page.settings"],
  "plugins/page/sources": ["page.sources"],
};

export function approvedComponentIds(pkg: string): ReadonlySet<string> | undefined {
  if (Object.hasOwn(APPROVED_UI_PLUGINS, pkg)) return new Set(APPROVED_UI_PLUGINS[pkg]);
  if (Object.hasOwn(APPROVED_SURFACE_COMPONENTS, pkg)) return new Set(APPROVED_SURFACE_COMPONENTS[pkg]);
  return undefined;
}
