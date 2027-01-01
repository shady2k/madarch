import type { ReactElement } from "react";
import {
  fillTarget,
  hashHref,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiFormActionsProps,
  type UiPageHeaderProps,
} from "@madarch/contract-ui";
import { goHash } from "./hash.ts";
import { t } from "./messages.ts";
import { OnboardingCard } from "./shell.tsx";

function withQuery(href: string, source: string): string {
  const query = new URLSearchParams({ onboarding: "1", source }).toString();
  return href.includes("?") ? `${href}&${query}` : `${href}?${query}`;
}

function offerTarget(context: UiComponentContext, sourceId: string): string | undefined {
  const href = fillTarget(context);
  return href && sourceId ? withQuery(href, sourceId) : undefined;
}

function OfferActions({
  context,
  target,
}: {
  readonly context: UiComponentContext;
  readonly target: string | undefined;
}) {
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Actions className="ui-onboarding-footer">
      <Button
        type="button"
        disabled={!target}
        disabledReason={t("fill-unavailable")}
        onClick={() => {
          if (target) goHash(target);
        }}
      >
        {t("fill-now")}
      </Button>
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          goHash(hashHref());
        }}
      >
        {t("fill-later")}
      </Button>
    </Actions>
  );
}

export function FillOffer({
  context,
  workspaceName,
  sourceId,
  sourceName,
  sourceTypeLabel,
  sourceLocation,
}: {
  readonly context: UiComponentContext;
  readonly workspaceName?: string;
  readonly sourceId: string;
  readonly sourceName: string;
  readonly sourceTypeLabel?: string;
  readonly sourceLocation?: string;
}): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Card = context.component("ui.card");
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const target = offerTarget(context, sourceId);
  return (
    <OnboardingCard context={context} {...(workspaceName ? { workspaceName } : {})}>
      <PageHeader title={t("connected-title")} description={t("connected-description")} />
      <Card
        className="ui-onboarding-summary"
        content={
          <div className="ui-onboarding-summary-body">
            <div className="ui-onboarding-summary-head">
              <h2 className="ui-onboarding-summary-title">{sourceName || sourceLocation || sourceId}</h2>
              <Badge variant="key">{t("connected-badge")}</Badge>
            </div>
            {sourceTypeLabel ? <p className="ui-onboarding-summary-type">{sourceTypeLabel}</p> : null}
            {sourceLocation ? <p className="ui-onboarding-summary-path">{sourceLocation}</p> : null}
          </div>
        }
      />
      <p className="ui-onboarding-note">{t("connected-question")}</p>
      <OfferActions context={context} target={target} />
    </OnboardingCard>
  );
}
