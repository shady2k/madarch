import "./dom-init.ts";
import mermaid from "mermaid";

let seq = 0;
let queue: Promise<unknown> = Promise.resolve();

export function renderMermaidSvg(source: string, theme: "light" | "dark" = "light"): Promise<string> {
  const next = queue.then(async () => {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "loose",
      theme: theme === "dark" ? "dark" : "default",
      flowchart: { htmlLabels: false },
    });
    await mermaid.parse(source);
    const { svg } = await mermaid.render(`madarch-mmd-${String(++seq)}`, source);
    if (!svg.includes("<svg")) throw new Error("Mermaid produced empty SVG");
    return svg;
  });
  queue = next.catch(() => undefined);
  return next;
}
