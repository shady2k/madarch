import { GlobalRegistrator } from "@happy-dom/global-registrator";

// Happy DOM supplies its own window messaging methods. Keep Bun's worker port.
export const send = postMessage.bind(globalThis);
export const listen = addEventListener.bind(globalThis);
GlobalRegistrator.register();

function textWidth(this: Pick<Node, "textContent">) {
  return Math.max(24, (this.textContent ?? "").length * 8);
}
for (const name of ["SVGElement", "SVGGraphicsElement", "SVGTextContentElement", "SVGTextElement"] as const) {
  const prototype = Reflect.get(globalThis, name) as { prototype: SVGElement } | undefined;
  if (prototype)
    Object.assign(prototype.prototype, {
      getComputedTextLength: textWidth,
      getBBox(this: SVGElement) {
        return { x: 0, y: 0, width: textWidth.call(this), height: 24 };
      },
    });
}
