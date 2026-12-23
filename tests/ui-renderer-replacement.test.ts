import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiSlots } from "../packages/contracts/ui/src/index.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";

for (const action of ["replace", "remove"] as const) {
  void test(`${action} during a lazy import keeps the old renderer from replacing a live placeholder`, async () => {
    const load = Promise.withResolvers<UiSlots["renderer"]>();
    const declaration = { slot: "renderer", url: "/ui/old.js", version: "1", formats: ["mermaid"] } as const;
    const slots = loadSlots([{ slot: "renderer", declaration, handler: { load: () => load.promise } }]);
    const host = document.body.appendChild(document.createElement("div"));
    try {
      const placeholder = host.appendChild(slots.renderBlock("mermaid", "diagram"));
      const render = () => document.createElement("svg");
      slots.update({
        removed: [{ slot: "renderer", id: "mermaid" }],
        changed:
          action === "replace"
            ? [{ slot: "renderer", declaration: { ...declaration, url: "/ui/new.js" }, handler: { render } }]
            : [],
      });
      load.resolve(render);
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(host.firstElementChild, placeholder);
      assert.equal(slots.renderBlock("mermaid", "diagram").tagName, action === "replace" ? "SVG" : "PRE");
    } finally {
      host.remove();
    }
  });
}
