import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
  type UiWorkspaceSettingsProps,
  type UiWorkspaceSettingsSection,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

function visibleSections(raw: UiWorkspaceSettingsProps): readonly UiWorkspaceSettingsSection[] {
  const sections = raw.sections;
  if (raw.access === "user") return sections.filter((section) => section.group !== "admin");
  return sections;
}

function MobileGroup({
  context,
  title,
  sections,
  groupId,
}: {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly sections: readonly UiWorkspaceSettingsSection[];
  readonly groupId: string;
}): ReactElement {
  const Card = context.component("ui.card");
  return (
    <section className="flex flex-col gap-2" data-settings-mobile-group={groupId}>
      <h2 className="m-0 px-0.5 text-micro font-semibold uppercase tracking-[0.04em] text-muted">{title}</h2>
      <Card
        variant="map"
        items={sections.map((section) => ({
          id: section.id,
          ...(section.icon ? { icon: section.icon } : {}),
          label: section.label,
          description: section.description ?? "",
          ...(section.href ? { href: section.href } : {}),
        }))}
      />
    </section>
  );
}

function MobileIndex({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiWorkspaceSettingsProps;
}): ReactElement {
  const sections = visibleSections(raw);
  const personal = sections.filter((section) => section.group !== "admin");
  const admin = sections.filter((section) => section.group === "admin");
  return (
    <div className="flex flex-col gap-5" data-testid="settings-mobile-index">
      <MobileGroup
        context={context}
        groupId="personal"
        title={raw.personalLabel ?? t("personal")}
        sections={personal}
      />
      {admin.length ? (
        <MobileGroup context={context} groupId="admin" title={raw.adminLabel ?? t("admin")} sections={admin} />
      ) : null}
    </div>
  );
}

function SettingsBody({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiWorkspaceSettingsProps;
}): ReactElement {
  if (raw.showingSection === true) return <>{raw.children as ReactNode}</>;
  return (
    <>
      <div className="md:hidden">
        <MobileIndex context={context} raw={raw} />
      </div>
      <div className="hidden md:block">{raw.children as ReactNode}</div>
    </>
  );
}

export default function WorkspaceSettingsPlugin({
  context,
  props,
}: UiReactComponentProps<UiWorkspaceSettingsProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiWorkspaceSettingsProps;
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const headingId = raw.headingId ?? "workspace-settings-title";
  return (
    <article
      data-testid={raw.testId ?? "workspace-settings"}
      className={cn("ui-workspace-settings pref-page min-w-0", raw.className)}
    >
      {raw.showingSection === true ? null : (
        <div className="mb-3" id={headingId}>
          <PageHeader
            title={raw.title}
            {...(raw.description ? { description: raw.description } : {})}
            {...(raw.actions ? { actions: raw.actions } : {})}
          />
        </div>
      )}
      <SettingsBody context={context} raw={raw} />
    </article>
  );
}
