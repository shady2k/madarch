import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ReactElement } from "react";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { uiPlugin, type UiReactComponentProps, type UiToken } from "../packages/contracts/ui/src/index.ts";
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../packages/ui-primitives/src/index.ts";
import { createWeb } from "../plugins/interface/web/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { createThemeDefault, themeDefaultUi } from "../plugins/ui/theme-default/src/index.ts";

interface ReactLike {
  readonly act: (cb: () => void | Promise<void>) => Promise<void>;
  readonly createElement: (
    type: unknown,
    props: Record<string, unknown> | null,
    ...children: unknown[]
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
  manifest: { id: "ops-stub", requires: [], provides: [operations.name] },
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
  const kernel = createKernel({
    plugins: [
      opsPlugin,
      themePlugin,
      ...extraPlugins,
      createWeb({ port, health: () => ({ live: true, ready: true }), plugins: () => [] }, slots),
    ],
    grants: {
      "ops-stub": { read: [], provide: [operations.name] },
      ...Object.fromEntries(slots.map(({ name }) => [name, { read: [], provide: [name] }])),
      web: { read: [operations.name, ...slots.map(({ name }) => name)], provide: [] },
    },
  });
  return { start: () => kernel.start(), stop: () => kernel.stop() };
}

export function writeTempPlugin(name: string, source: string): { readonly file: string; readonly cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `madarch-${name}-`));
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
      Dialog,
      { open, onOpenChange: setOpen },
      h(
        DialogTrigger,
        { asChild: true },
        h(Button, { variant: "outline", size: "default", "data-testid": "alpha-open" }, "Open dialog"),
      ),
      h(
        DialogContent,
        null,
        h(DialogHeader, null, h(DialogTitle, null, "Alpha Dialog")),
        h(DialogBody, null, "Shared React portal body"),
      ),
    ),
  );
}

export function BetaWidget({ context }: UiReactComponentProps): ReactElement {
  const [clicks, setClicks] = SharedReact.useState(0);
  return h(
    "section",
    { "data-widget": "beta", "data-instance": context.instanceId },
    h(
      Tooltip,
      { defaultOpen: true },
      h(
        TooltipTrigger,
        { asChild: true },
        h(
          Button,
          {
            variant: "outline",
            size: "default",
            "data-testid": "beta-inc",
            onClick: () => {
              setClicks((n) => n + 1);
            },
          },
          `Beta ${String(clicks)}`,
        ),
      ),
      h(TooltipContent, null, "Beta tooltip content"),
    ),
  );
}
