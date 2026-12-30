import assert from "node:assert/strict";
import type { Browser } from "playwright-core";
import { snapshot, verifyCapture } from "./screen-checks.ts";
import type { Reference } from "./screen-model.ts";

const clean = `<!doctype html><main id="app">
  <span style="display:contents" data-ui-component="ui.button" data-ui-props='{"label":"Action"}'>
    <button style="position:absolute;left:20px;top:20px;width:100px;height:30px">Action</button>
  </span>
  <span style="display:contents" data-ui-component="ui.badge" data-ui-props='{}'>
    <span style="position:absolute;left:150px;top:20px;width:100px;height:30px">Status</span>
  </span>
</main>`;

export async function selfTest(browser: Browser) {
  const viewport = { width: 390, height: 844 };
  const page = await browser.newPage({ viewport });
  try {
    await page.setContent(clean);
    const initial = await snapshot(page);
    const reference: Reference = { frameId: "fixture", revision: "1", viewport, instances: initial.instances };
    const inspect = async () => verifyCapture(reference, await snapshot(page), new Map());
    assert.deepEqual(await inspect(), []);
    const cases = [
      ["instance", "<span data-ui-component='ui.button'><button>Extra</button></span>"],
      ["bbox", "<style>#app button {left:26px!important}</style>"],
      ["viewport", "<style>#app button {left:380px!important}</style>"],
      ["diagram-error", "<span data-diagram-error='1'>diagram error</span>"],
      ["ownership", "<button>Raw HTML button</button>"],
    ] as const;
    const results = [];
    for (const [check, html] of cases) {
      await page.setContent(clean);
      await page.locator("#app").evaluate((node, html) => {
        node.insertAdjacentHTML("beforeend", html);
      }, html);
      const violations = await inspect();
      assert.ok(
        violations.some((v) => v.check === check),
        JSON.stringify({ check, violations }),
      );
      results.push({ check, violations });
    }
    return results;
  } finally {
    await page.close();
  }
}
