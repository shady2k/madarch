import { GlobalRegistrator } from "@happy-dom/global-registrator";

interface SvgProto {
  getBBox?: () => { x: number; y: number; width: number; height: number };
  getComputedTextLength?: () => number;
  textContent?: string | null;
}

const nativeHttp = {
  fetch: globalThis.fetch,
  Request: globalThis.Request,
  Response: globalThis.Response,
  Headers: globalThis.Headers,
  Blob: globalThis.Blob,
  File: globalThis.File,
};

if (typeof (globalThis as { document?: unknown }).document === "undefined") {
  GlobalRegistrator.register();
  // Keep Bun's HTTP and Blob primitives so Bun.serve and native fetch keep working.
  for (const [key, value] of Object.entries(nativeHttp)) {
    Object.defineProperty(globalThis, key, { value, writable: true, configurable: true, enumerable: true });
  }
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
