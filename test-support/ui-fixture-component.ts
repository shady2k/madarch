import type { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { ReactElement } from "react";
import {
  uiExtensions,
  type UiComponentContext,
  type UiModule,
  type UiReactComponentProps,
} from "../packages/contracts/ui/src/index.ts";

export function fixtureComponent<P extends object>(
  render: (args: UiReactComponentProps<P>) => ReactElement | null,
): (props: object, context: UiComponentContext) => ReactElement | null {
  return (props, context) => render({ context, props: props as P });
}

export const inspectFixtureUi: NonNullable<NonNullable<Parameters<typeof createKernel>[0]>["inspectExtensions"]> =
  () => (value) =>
    uiExtensions(value as UiModule | readonly UiModule[]);
