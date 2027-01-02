import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ReactElement, ReactNode } from "react";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import {
  uiExtensions,
  uiPlugin,
  type UiButtonProps,
  type UiChoiceMenuProps,
  type UiModule,
  type UiReactComponentProps,
  type UiSheetProps,
  type UiToken,
} from "../packages/contracts/ui/src/index.ts";
import { createWeb } from "../plugins/interface/web/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { createThemeDefault, themeDefaultUi } from "../plugins/ui/theme-default/src/index.ts";

interface ReactLike {
  readonly act: (cb: () => void | Promise<void>) => Promise<void>;
  readonly createElement: (
    type: string | symbol | object | ((props: never) => ReactNode),
    props: object | null,
    ...children: ReactNode[]
  ) => ReactElement;
  readonly useState: <T>(initial: T) => [T, (next: T | ((prev: T) => T)) => void];
}

export const SharedReact = __modules.react as ReactLike;
const h = SharedReact.createElement;

const emptyOps: Operations = {
  list: () => [],
  describe: () => undefined,
  invoke: () => Promise.reject(new Error("unused")),
};

const opsPlugin = {
  manifest: { version: "0.1.0", id: "ops-stub", requires: [], provides: [operations] },
  setup(ctx: { provide: (token: typeof operations, value: Operations) => void }) {
    ctx.provide(operations, emptyOps);
  },
};

export function startWebServer(
  port: number,
  themePlugin = createThemeDefault(),
  themeToken = themeDefaultUi,
  extra: UiToken[] = [],
  extraPlugins: ReturnType<typeof uiPlugin>[] = [],
) {
  const slots = [themeToken, ...extra];
  const uiPlugins = [themePlugin, ...extraPlugins];
  const providesById = new Map(uiPlugins.map((plugin) => [plugin.manifest.id, plugin.manifest.provides]));
  const slotNames = new Set(slots.map((slot) => slot.name));
  const kernel = createKernel({
    plugins: [
      opsPlugin,
      ...uiPlugins,
      createWeb({ port, health: () => ({ live: true, ready: true }), plugins: () => [] }, slots),
    ],
    inspectExtensions: ({ name }) =>
      slotNames.has(name) ? (value) => uiExtensions(value as UiModule | readonly UiModule[]) : undefined,
    grants: {
      "ops-stub": { read: [], provide: [operations] },
      ...Object.fromEntries(
        slots.map((slot) => [slot.name, { read: [], provide: providesById.get(slot.name) ?? [slot] }]),
      ),
      web: { read: [operations, ...slots], provide: [] },
    },
  });
  return { start: () => kernel.start(), stop: () => kernel.stop() };
}

export function writeTempPlugin(name: string, source: string, parent = os.tmpdir()) {
  const dir = fs.mkdtempSync(path.resolve(parent, `madarch-${name}-`));
  const file = path.join(dir, `${name}.tsx`);
  fs.writeFileSync(file, source, "utf8");
  return {
    file,
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function AlphaWidget({ context }: UiReactComponentProps): ReactElement {
  const [clicks, setClicks] = SharedReact.useState(0);
  const [open, setOpen] = SharedReact.useState(false);
  const Button = context.component<UiButtonProps>("ui.button");
  const Sheet = context.component<UiSheetProps>("ui.sheet");
  return h(
    "section",
    { "data-widget": "alpha", "data-instance": context.instanceId },
    h(
      Button,
      {
        variant: "default",
        size: "default",
        "data-testid": "alpha-inc",
        onClick: () => {
          setClicks((n) => n + 1);
        },
      },
      `Alpha ${String(clicks)}`,
    ),
    h(
      Button,
      {
        variant: "outline",
        size: "default",
        "data-testid": "alpha-open",
        onClick: () => {
          setOpen(true);
        },
      },
      "Open dialog",
    ),
    h(Sheet, { open, onOpenChange: setOpen, title: "Alpha Dialog" }, "Shared React portal body"),
  );
}

const BETA_OPTIONS = [
  { value: "a", label: "Beta option A" },
  { value: "b", label: "Beta option B" },
] as const;

export function BetaWidget({ context }: UiReactComponentProps): ReactElement {
  const [clicks, setClicks] = SharedReact.useState(0);
  const [choice, setChoice] = SharedReact.useState("a");
  const [menuOpen, setMenuOpen] = SharedReact.useState(false);
  const Button = context.component<UiButtonProps>("ui.button");
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const inc = () => {
    setClicks((n) => n + 1);
  };
  const openMenu = () => {
    setMenuOpen(true);
  };
  return h(
    "section",
    { "data-widget": "beta", "data-instance": context.instanceId },
    h(
      Button,
      { variant: "outline", size: "default", "data-testid": "beta-inc", onClick: inc },
      `Beta ${String(clicks)}`,
    ),
    h(Button, { variant: "outline", size: "default", "data-testid": "beta-open", onClick: openMenu }, "Open menu"),
    h(ChoiceMenu, {
      label: "Mode",
      value: choice,
      open: menuOpen,
      onOpenChange: setMenuOpen,
      onChange: setChoice,
      options: BETA_OPTIONS,
    }),
  );
}
