import { hashHref, type UiButtonProps, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";

function pageHref(context: UiComponentContext, pageId: string): string | undefined {
  return context.pages?.find((page) => page.pageId === pageId)?.href;
}
function catalogHref(context: UiComponentContext): string {
  return pageHref(context, "catalog") ?? hashHref("catalog");
}
function connectHref(context: UiComponentContext): string | undefined {
  const sources = pageHref(context, "sources");
  if (!sources || !context.operations.some(({ name }) => name === "connections.connect")) return undefined;
  return `${sources}/connect`;
}

export function FirstRun({ context }: { readonly context: UiComponentContext }) {
  const Card = context.component("ui.card");
  const Button = context.component<UiButtonProps>("ui.button");
  const connect = connectHref(context);
  return (
    <Card
      title={t("start-title")}
      description={t("start-description")}
      ordered
      items={[{ label: t("start-step-types") }, { label: t("start-step-method") }, { label: t("start-step-first") }]}
      actions={
        <>
          <Button href={catalogHref(context)}>{t("start-catalog")}</Button>
          {connect ? (
            <Button href={connect} variant="outline">
              {t("start-fill")}
            </Button>
          ) : null}
        </>
      }
    />
  );
}
