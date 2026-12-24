import { createElement, type ReactElement } from "react";
import type { UiAlertProps, UiPageHeaderProps, UiReactComponentProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export default function Logs({ context }: UiReactComponentProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Alert = context.component<UiAlertProps>("ui.alert");
  return createElement("section", null, <PageHeader title={t("title")} />, <Alert>{t("unavailable")}</Alert>);
}
