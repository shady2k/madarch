import type { ReactElement } from "react";
import type { UiPageHeaderProps, UiReactComponentProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export default function Logs({ context }: UiReactComponentProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <section>
      <PageHeader title={t("title")} />
      <p role="status">{t("unavailable")}</p>
    </section>
  );
}
