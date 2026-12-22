export type UiColorTheme = "light" | "dark";

export interface ColorTheme {
  readonly read: () => UiColorTheme;
  readonly set: (theme: UiColorTheme) => void;
  readonly toggle: () => UiColorTheme;
  readonly sync: () => void;
  readonly subscribe: (listener: () => void) => () => void;
}

let runtime: ColorTheme | undefined;

export function installColorTheme(value: ColorTheme | undefined): void {
  runtime = value;
}

const noop = (): void => undefined;
const noopSubscribe = (): (() => void) => noop;

export const colorTheme: ColorTheme = Object.freeze({
  read: (): UiColorTheme => runtime?.read() ?? "light",
  set: (theme: UiColorTheme): void => {
    runtime?.set(theme);
  },
  toggle: (): UiColorTheme => runtime?.toggle() ?? "light",
  sync: (): void => {
    runtime?.sync();
  },
  subscribe: (listener: () => void): (() => void) => runtime?.subscribe(listener) ?? noopSubscribe(),
});
