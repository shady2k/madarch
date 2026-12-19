import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runUiArchitecture } from "../gates/ui-architecture.ts";

interface Pair {
  readonly name: string;
  readonly rule: string;
  readonly passFiles: Readonly<Record<string, string>>;
  readonly failFiles: Readonly<Record<string, string>>;
}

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

const PAIRS: readonly Pair[] = [
  {
    name: "raw-ui-element",
    rule: "ui-arch/raw-ui-element",
    passFiles: {
      "plugins/view/demo/src/browser.tsx": `import { Button } from "@madarch/ui-primitives";\nexport default function Demo() { return <Button>Ok</Button>; }\n`,
    },
    failFiles: {
      "plugins/view/demo/src/browser.tsx": `export default function Demo() { return <button type="button">Raw</button>; }\n`,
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
];

export function runUiArchitectureFixtures(): number {
  for (const pair of PAIRS) {
    const passViolations = runOnFiles(pair.passFiles);
    assert.equal(passViolations.length, 0, `${pair.name} pass fixture failed: ${JSON.stringify(passViolations)}`);
    const failViolations = runOnFiles(pair.failFiles);
    assert.ok(
      failViolations.some((v) => v.rule === pair.rule),
      `${pair.name} fail fixture missed ${pair.rule}: ${JSON.stringify(failViolations)}`,
    );
  }
  return PAIRS.length;
}
