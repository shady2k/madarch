import type { Plugin } from "../packages/plugin-api/src/index.ts";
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

type FixtureComponent = ReturnType<typeof fixtureComponent>;
type FixtureContextOptions = Partial<
  Pick<UiComponentContext, "instanceId" | "componentId" | "invoke" | "operations" | "pages" | "props">
>;

export function fixtureProps<P extends object>(
  render: (props: P) => ReactElement | null,
  calls?: P[],
): FixtureComponent {
  return fixtureComponent<P>(({ props }) => {
    if (!props) throw new Error("Missing fixture component props");
    calls?.push(props);
    return render(props);
  });
}

export function fixtureUiContext(
  components: Readonly<Record<string, FixtureComponent>>,
  options: FixtureContextOptions = {},
  missingComponent?: (id: string) => ReactElement | null,
): UiComponentContext {
  const context: UiComponentContext = {
    instanceId: "ui-fixture",
    componentId: "test",
    operations: [],
    signal: new AbortController().signal,
    invoke: () => Promise.resolve({}),
    hasReactComponent: (id) => Object.hasOwn(components, id),
    component: (id) => (props) => {
      const render = components[id];
      if (render) return render(props, context);
      if (missingComponent) return missingComponent(id);
      throw new Error(`Missing fixture component ${id}`);
    },
    renderBlock: () => {
      throw new Error("Unexpected block render in UI fixture");
    },
    renderComponent: () => Promise.reject(new Error("Unexpected DOM render in UI fixture")),
    ...options,
  };
  return context;
}

export function captureFixtureUi(plugin: Plugin, name: string): readonly UiModule[] {
  let modules: readonly UiModule[] = [];
  void plugin.setup({
    provide: (token, value) => {
      if (token.name !== name) throw new Error(`Unexpected fixture service ${token.name}`);
      const contribution = value as UiModule | readonly UiModule[];
      modules = "slot" in contribution ? [contribution] : contribution;
      return () => {};
    },
    get: () => undefined,
    effect: () => {
      throw new Error("Unexpected fixture effect");
    },
    log: { log: () => {} },
    withSpan: async (_name, work) => work(),
    signal: new AbortController().signal,
  });
  return modules;
}
