import type { ReactElement } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export function ObjectStatements({
  context,
  id,
  revision,
}: {
  context: UiComponentContext;
  id: string;
  revision: number;
}): ReactElement {
  const Evidence = context.component("ui.evidence-panel");
  const Link = context.component("ui.statement-link");
  const bindings = context.props?.evidencePanel;
  return (
    <Evidence page={id} sourceId={id} revision={revision} Link={Link} title={t("statements")} bindings={bindings} />
  );
}
