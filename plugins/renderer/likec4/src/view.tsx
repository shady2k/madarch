import { useMemo, type ReactElement } from "react";
import { LikeC4Model } from "@likec4/core/model";
import { LikeC4ModelProvider, LikeC4View } from "likec4/react";

function load(data: object) {
  try {
    const model = LikeC4Model.create(data as never);
    const view = model.views().next().value;
    return view ? { model, viewId: view.id } : null;
  } catch {
    return null;
  }
}

export default function LikeC4Diagram({ data }: { readonly data: object }): ReactElement {
  const diagram = useMemo(() => load(data), [data]);
  if (!diagram) return <div data-diagram-error="1" />;
  const theme = document.documentElement.dataset.theme;
  return (
    <div className="dg-likec4-view" data-testid="likec4-diagram">
      <LikeC4ModelProvider likec4model={diagram.model}>
        <LikeC4View
          viewId={diagram.viewId}
          browser={false}
          injectFontCss={false}
          colorScheme={theme === "dark" || theme === "light" ? theme : undefined}
        />
      </LikeC4ModelProvider>
    </div>
  );
}
