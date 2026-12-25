import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runUiArchitecture } from "../gates/ui-architecture.ts";
import { isWarning } from "../gates/scan.ts";
import { FORM_ACTION_FIXTURES } from "./ui-form-actions.fixtures.ts";
function runOnFiles(files: Readonly<Record<string, string>>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-ui-arch-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    return runUiArchitecture(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const PAIRS = [
  {
    name: "raw-ui-element",
    rule: "ui-arch/raw-ui-element",
    passFiles: {
      "plugins/page/demo/src/browser.tsx": `export default function Demo({ Button }: { Button: React.ComponentType<React.PropsWithChildren> }) { return <Button>Ok</Button>; }\n`,
    },
    failFiles: {
      "plugins/page/demo/src/browser.tsx": `export default function Demo() { return <button type="button">Raw</button>; }\n`,
    },
  },
  {
    name: "disclosure-owns-details",
    rule: "ui-arch/raw-ui-element",
    passFiles: {
      "plugins/ui/disclosure/src/browser.tsx": "export default () => <details><summary /></details>;\n",
    },
    failFiles: {
      "plugins/page/demo/src/browser.tsx": "export default () => <details />;\n",
    },
  },
  {
    name: "disclosure-owns-summary",
    rule: "ui-arch/raw-ui-element",
    passFiles: {
      "plugins/ui/disclosure/src/browser.tsx": "export default () => <details><summary /></details>;\n",
    },
    failFiles: {
      "plugins/ui/demo/src/browser.tsx": "export default () => <summary />;\n",
    },
  },
  {
    name: "inline-style",
    rule: "ui-arch/inline-style",
    passFiles: {
      "plugins/ui/demo/src/browser.tsx": `export default function Demo() { return <div className="bg-page text-ink">Ok</div>; }\n`,
    },
    failFiles: {
      "plugins/ui/demo/src/browser.tsx": `export default function Demo() { return <div style={{ color: "red" }}>Bad</div>; }\n`,
    },
  },
  {
    name: "raw-color",
    rule: "ui-arch/raw-color",
    passFiles: {
      "plugins/ui/demo/src/browser.tsx": `export default function Demo() { return <div className="bg-[var(--surface-card)]">Ok</div>; }\n`,
    },
    failFiles: {
      "plugins/ui/demo/src/browser.tsx": `export default function Demo() { return <div className="bg-[#ff00aa]">Bad</div>; }\n`,
    },
  },
  {
    name: "no-dom-render",
    rule: "ui-arch/no-dom-render",
    passFiles: {
      "plugins/nav/sidebar/src/browser.tsx": `export default function Nav() { return <nav className="ui-sidebar" />; }\n`,
    },
    failFiles: {
      "plugins/nav/sidebar/src/browser.tsx": `export default function Nav() { return document.createElement("div"); }\n`,
    },
  },
  {
    name: "drawing-element",
    rule: "ui-arch/drawing-element",
    passFiles: {
      "plugins/ui/charts/src/browser.tsx": `export default function Chart() { return <section className="ui-charts" />; }\n`,
    },
    failFiles: {
      "plugins/ui/charts/src/browser.tsx": `export default function Chart() { return <svg><rect /></svg>; }\n`,
    },
  },
  {
    name: "no-dom-adapter",
    rule: "ui-arch/no-dom-adapter",
    passFiles: {
      "packages/contracts/ui/src/helpers.ts": `export const hashHref = (...p: string[]) => "#" + p.join("/");\n`,
    },
    failFiles: {
      "packages/contracts/ui/src/dom.ts": `export const element = (t: string) => document.createElement(t);\n`,
    },
  },
  {
    name: "no-legacy-slot-contract",
    rule: "ui-arch/no-legacy-slot",
    passFiles: {
      "packages/contracts/ui/src/index.ts": `export type UiSlot = "component" | "page" | "renderer" | "theme";\n`,
    },
    failFiles: {
      "packages/contracts/ui/src/index.ts": `type LegacySlot = "home" | "onboarding";\nexport type UiSlot = LegacySlot | "page";\n`,
    },
  },
  {
    name: "no-legacy-slot-web",
    rule: "ui-arch/no-legacy-slot",
    passFiles: {
      "plugins/interface/web/src/slots.ts": `export function ok(item: { slot: string }) { return item.slot === "page"; }\n`,
    },
    failFiles: {
      "plugins/interface/web/src/slots.ts": `export function bad(item: { slot: string }) { return item.slot === "home"; }\n`,
    },
  },
  {
    name: "web-hardcoded-tabs",
    rule: "ui-arch/web-ui-coupling",
    passFiles: {
      "plugins/interface/web/src/slots.ts": `export const mountRegion = (region: string) => region;\n`,
    },
    failFiles: {
      "plugins/interface/web/src/slots.ts": `export const tabNode = { componentId: "ui.tabs", instanceId: "workspace-tabs" };\n`,
    },
  },
  {
    name: "web-tech-menu-shell",
    rule: "ui-arch/web-ui-coupling",
    passFiles: {
      "plugins/interface/web/src/shell.ts":
        'export const shell = `<nav id="navigation"></nav><main id="workspace"></main>`;\n',
    },
    failFiles: {
      "plugins/interface/web/src/shell.ts":
        'export const shell = `<nav><a href="#operations">Operations</a></nav><div id="tabs"></div>`;\n',
    },
  },
  {
    name: "web-scenario-selection",
    rule: "ui-arch/web-ui-coupling",
    passFiles: {
      "plugins/interface/web/src/browser.ts": `export const pick = (id: string) => id;\n`,
    },
    failFiles: {
      "plugins/interface/web/src/browser.ts": `export const check = (ops: string[]) => ops.includes("workspace.current");\n`,
    },
  },
  {
    name: "web-no-dom-render",
    rule: "ui-arch/no-dom-render",
    passFiles: {
      "plugins/interface/web/src/browser.ts": `export const ok = (id: string) => id;
`,
    },
    failFiles: {
      "plugins/interface/web/src/browser.ts": `export const bad = () => document.createElement("div");
`,
    },
  },
  {
    name: "web-no-html-sink",
    rule: "ui-arch/no-dom-render",
    passFiles: {
      "plugins/interface/web/src/dom-host.ts": `export const set = (n: HTMLElement, s: string) => { n.textContent = s; };
`,
    },
    failFiles: {
      "plugins/interface/web/src/dom-host.ts": `export const set = (n: HTMLElement, s: string) => { n.innerHTML = s; };
`,
    },
  },
  {
    name: "contract-storage",
    rule: "ui-arch/contract-storage",
    passFiles: {
      "packages/contracts/ui/src/theme.ts": `export const key = "localStorage";\nexport type T = { localStorage?: string };\nconst obj = { localStorage: key };\nexport const same = (row: { localStorage: string }) => obj.localStorage + row.localStorage;\n`,
    },
    failFiles: {
      "packages/contracts/ui/src/theme.ts": `export const read = () => localStorage.getItem("madarch.color-theme");\n`,
      "packages/contracts/ui/src/bracket.ts": `export const read = () => globalThis["localStorage"];\n`,
      "packages/contracts/ui/src/reflect.ts": `export const read = () => Reflect.get(globalThis, "localStorage");\n`,
    },
  },
  {
    name: "contract-session-storage",
    rule: "ui-arch/contract-storage",
    passFiles: {
      "packages/contracts/ui/src/theme.ts": `export const subscribe = () => undefined;\n`,
    },
    failFiles: {
      "packages/contracts/ui/src/theme.ts": `export const save = (value: string) => sessionStorage.setItem("k", value);\n`,
    },
  },
  {
    name: "contract-dom",
    rule: "ui-arch/contract-dom",
    passFiles: {
      "packages/contracts/ui/src/theme.ts": `export const apply = (value: string) => value;\nconst obj = { document: "page", window: "main" };\nconst spec = { window: "main" };\nexport const read = () => obj.document + obj.window + spec.window;\ninterface X { document(): string; window?: number; }\nclass C { document = 1; window = 2; get navigator() { return 3; } }\nimport { document as doc } from "./dep";\nexport { doc as exported };\nconst { document: bound } = globalThis;\nexport type Y = X | C | typeof bound;\n`,
    },
    failFiles: {
      "packages/contracts/ui/src/theme.ts": `export const apply = (value: string) => { document.documentElement.dataset.theme = value; };\n`,
      "packages/contracts/ui/src/bracket.ts": `export const read = () => globalThis["document"];\n`,
      "packages/contracts/ui/src/template.ts": "export const read = () => globalThis[`document`];\n",
      "packages/contracts/ui/src/cast.ts": `export const read = () => (globalThis as Record<string, unknown>)["window"];\n`,
      "packages/contracts/ui/src/reflect.ts": `export const read = () => Reflect.get(globalThis, "document");\n`,
    },
  },
  ...FORM_ACTION_FIXTURES,
  {
    name: "contract-window",
    rule: "ui-arch/contract-dom",
    passFiles: {
      "packages/contracts/ui/src/theme.ts": `export type Listener = () => void;\n`,
    },
    failFiles: {
      "packages/contracts/ui/src/theme.ts": `export const listen = (fn: () => void) => window.addEventListener("storage", fn);\n`,
    },
  },
];
export function runUiArchitectureFixtures(): number {
  for (const pair of PAIRS) {
    const passViolations = runOnFiles(pair.passFiles);
    assert.equal(passViolations.length, 0, `${pair.name} pass fixture failed: ${JSON.stringify(passViolations)}`);
    const failViolations = runOnFiles(pair.failFiles);
    const files = Object.keys(pair.failFiles);
    assert.ok(
      files.every((file) => failViolations.some((v) => v.file === file && v.rule === pair.rule && !isWarning(v))),
      `${pair.name} fail fixture missed error ${pair.rule}: ${JSON.stringify(failViolations)}`,
    );
  }
  return PAIRS.length;
}
