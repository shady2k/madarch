# UI Kit feedback components (W1-5)

Shared feedback surfaces built on top of the synced UI Kit primitives:

- `ui.confirmation-panel` (`plugins/ui/confirmation-panel`) — in-flow confirmation panel (`role="group"`), not a modal dialog and without a focus trap. Composes arbitrary children, typically an explanation and `ui.button` actions. Replaces inline confirm state in `plugins/page/automations`.
- `ui.page-loading` (`plugins/ui/page-loading`) — page-level loading indicator using the theme's `.page-loading-*` styles and `.ui-visually-hidden` label. `variant="page"` renders the cold-open spinner (`role="status"`); `variant="strip"` renders the indeterminate top strip (`role="progressbar"`), optionally gated by `active`. Used by the web shell while a page route loads.
- `ui.offline-action` (`plugins/ui/offline-action`) — wraps an action with an offline explanation via `ui.tooltip` (and a native `title` fallback when the tooltip is unavailable). The caller supplies `offline: boolean`; the component does not read connectivity globals. Used for the source connection action when the server cannot be reached.

All three are registered through `gates/ui-approved-plugins.ts`, wired in `apps/madarch/src/web-plugins.ts`, and covered by `tests/ui-feedback-components.test.ts`. Locales live next to `ui.offline-action` (`en`/`ru`) and no raw i18n keys are passed to callers.
