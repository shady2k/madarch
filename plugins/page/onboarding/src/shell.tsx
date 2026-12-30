import type { ReactElement, ReactNode } from "react";
import type { UiBadgeProps, UiComponentContext } from "@madarch/contract-ui";

export function OnboardingCard({
  context,
  workspaceName,
  badge,
  children,
  wide = false,
}: {
  readonly context: UiComponentContext;
  readonly workspaceName?: string;
  readonly badge?: string;
  readonly children: ReactNode;
  readonly wide?: boolean;
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <div className="ui-onboarding-shell">
      <article className={wide ? "ui-onboarding-card ui-onboarding-card-wide" : "ui-onboarding-card"}>
        <div className="ui-onboarding-topbar">
          <div className="ui-onboarding-brand">
            <span className="ui-onboarding-brand-name">madarch</span>
            {workspaceName ? (
              <>
                <span className="ui-onboarding-brand-sep" aria-hidden="true">
                  /
                </span>
                <span className="ui-onboarding-workspace-name">{workspaceName}</span>
              </>
            ) : null}
          </div>
          {badge ? <Badge variant="outline">{badge}</Badge> : null}
        </div>
        <div className="ui-onboarding-body">{children}</div>
      </article>
    </div>
  );
}
