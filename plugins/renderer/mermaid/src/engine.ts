import "./dom-init.ts";
import mermaid from "mermaid";

let seq = 0;
let queue: Promise<void> = Promise.resolve();

function configureMermaid(theme: "light" | "dark"): void {
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "loose",
    theme: theme === "dark" ? "dark" : "default",
    flowchart: { htmlLabels: false },
  });
}

function nextId(): string {
  seq += 1;
  return `madarch-mmd-${String(seq)}`;
}

async function runSerialized<T>(task: () => Promise<T>): Promise<T> {
  const prev = queue;
  let release = (): void => {};
  queue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await task();
  } finally {
    release();
  }
}

export async function renderMermaidSvg(source: string, theme: "light" | "dark" = "light"): Promise<string> {
  return runSerialized(async () => {
    configureMermaid(theme);
    await mermaid.parse(source);
    const rendered = await mermaid.render(nextId(), source);
    if (!rendered.svg.includes("<svg")) throw new Error("Mermaid produced empty SVG");
    return rendered.svg;
  });
}
