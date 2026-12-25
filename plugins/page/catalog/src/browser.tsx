import { useMemo, useRef, useSyncExternalStore, type ReactElement } from "react";
import {
  hashHref,
  orderByRole,
  readerRole,
  readRoleSet,
  resolveRole,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
  type UiReaderRoleState,
  type UiRoleDefinition,
} from "@madarch/contract-ui";
import { CatalogToolbar, SectionEntries } from "./list-parts.tsx";
import { t } from "./messages.ts";
import type { CatalogBindings } from "./bindings.ts";
import type { CatalogEntry } from "./model.ts";
import { AreaMenu, CatalogDetailSheet } from "./parts.tsx";
import { useCatalogData, useCatalogState } from "./state.ts";

function useInspectFocus(setDetailOp: (op: string) => void) {
  const ref = useRef<HTMLElement | null>(null);
  const inspect = (entry: CatalogEntry, trigger: HTMLElement | null) => {
    ref.current = trigger;
    setDetailOp(entry.listOp);
  };
  const restore = (event: Event) => {
    const target = ref.current;
    ref.current = null;
    if (!target?.isConnected) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
  };
  return { inspect, restore };
}

type CatalogBodyProps = {
  readonly context: UiComponentContext;
  readonly entries: readonly CatalogEntry[];
  readonly role?: UiRoleDefinition | undefined;
};
const defaultRoleState = (): UiReaderRoleState => ({ role: null, chosen: true });
function CatalogBody({ context, entries, role }: CatalogBodyProps): ReactElement {
  const state = useCatalogState(entries);
  const areas = useMemo(() => orderByRole(state.allAreas, (area) => area.id, role), [state.allAreas, role]);
  const visible = useMemo(() => orderByRole(state.visible, (entry) => entry.areaId, role), [state.visible, role]);
  const { inspect, restore } = useInspectFocus(state.setDetailOp);
  const close = () => {
    state.setDetailOp("");
  };
  return (
    <div className="cat-root min-w-0 text-body text-ink">
      <CatalogToolbar context={context} state={state} />
      <div className="grid min-w-0 gap-3 min-[1180px]:grid-cols-[168px_minmax(0,1fr)] min-[1180px]:items-start min-[1180px]:gap-5">
        <AreaMenu
          context={context}
          areas={areas}
          allCount={state.queryMatches.length}
          selectedArea={state.areaId}
          selectedLabel={state.areaTitle}
          open={state.menuOpen}
          onToggle={() => {
            state.setMenuOpen((open) => !open);
          }}
          onSelect={state.pickArea}
        />
        <div className="min-w-0">
          {visible.length ? (
            <SectionEntries context={context} items={visible} onInspect={inspect} />
          ) : (
            <p role="status" className="m-0 text-small text-muted">
              {t("empty")}
            </p>
          )}
        </div>
      </div>
      <CatalogDetailSheet context={context} entry={state.detailEntry} onCloseAutoFocus={restore} onClose={close} />
    </div>
  );
}

function useRole(raw: unknown): UiRoleDefinition | undefined {
  const roleSet = useMemo(() => readRoleSet(raw), [raw]);
  const roleState = useSyncExternalStore(readerRole.subscribe, readerRole.read, defaultRoleState);
  return roleSet ? resolveRole(roleSet, roleState.role) : undefined;
}

export default function CatalogView({
  context,
  props,
}: UiReactComponentProps<{ readonly catalog?: CatalogBindings; readonly roles?: unknown }>): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Skeleton = context.component("ui.skeleton");
  const entries = useCatalogData(context, props?.catalog);
  const role = useRole(props?.roles);
  const actions = (
    <Button href={hashHref("settings")} variant="outline" size="sm" className="shrink-0 px-2.5 font-medium">
      {t("settings")}
    </Button>
  );
  return (
    <article className="cat-page min-w-0 [font-family:var(--font-sans)]">
      <div className="mb-4 border-b border-line pb-3">
        <PageHeader title={t("title")} titleStyle="sans" actions={actions} className="!mb-0" />
      </div>
      {entries === undefined ? <Skeleton label={t("title")} /> : null}
      {entries && !entries.length ? <p role="status">{t("unavailable")}</p> : null}
      {entries?.length ? <CatalogBody context={context} entries={entries} role={role} /> : null}
    </article>
  );
}
