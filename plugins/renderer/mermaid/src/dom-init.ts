import { GlobalRegistrator } from "@happy-dom/global-registrator";

interface SvgProto {
  getBBox?: () => { x: number; y: number; width: number; height: number };
  getComputedTextLength?: () => number;
  textContent?: string | null;
}

if (typeof (globalThis as { document?: unknown }).document === "undefined") {
  GlobalRegistrator.register();
}

function patchProto(ctorName: string): void {
  const ctor = (globalThis as unknown as Record<string, { prototype?: SvgProto } | undefined>)[ctorName];
  const proto = ctor?.prototype;
  if (!proto) return;
  proto.getBBox = function (this: SvgProto) {
    const len = this.textContent?.length ?? 4;
    return { x: 0, y: 0, width: Math.max(24, len * 8), height: 24 };
  };
  proto.getComputedTextLength = function (this: SvgProto) {
    return Math.max(24, (this.textContent?.length ?? 4) * 8);
  };
}

for (const name of ["SVGElement", "SVGGraphicsElement", "SVGTextContentElement", "SVGTextElement"]) {
  patchProto(name);
}
