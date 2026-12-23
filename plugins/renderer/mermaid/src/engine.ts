import { listen, send } from "./worker-dom.ts";
import mermaid from "mermaid";
import { bindDiagram } from "./bindings.ts";
import type { RenderInput } from "@madarch/contract-renderer";

let queue = Promise.resolve();
listen("message", (event: MessageEvent<{ id: number; input: RenderInput; source: string }>) => {
  const { id, input, source } = event.data;
  queue = queue.then(async () => {
    try {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "loose",
        theme: input.theme === "dark" ? "dark" : "default",
        flowchart: { htmlLabels: false },
      });
      const { svg } = await mermaid.render(`madarch-mmd-${String(id)}`, source);
      if (!svg.includes("<svg")) throw new Error("Mermaid produced empty SVG");
      send({ id, svg: bindDiagram(svg, input) });
    } catch (error) {
      send({ id, error: error instanceof Error ? error.message : String(error) });
    }
  });
});
send("ready");
