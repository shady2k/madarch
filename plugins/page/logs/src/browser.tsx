import { createElement, type ReactElement } from "react";
import type { UiPageHeaderProps, UiReactComponentProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export default function Logs({ context }: UiReactComponentProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const LogViewer = context.component("ui.log-viewer");
  return createElement(
    "section",
    null,
    <PageHeader title={t("title")} />,
    <LogViewer unavailableNotice={t("unavailable")} />,
  );
}
