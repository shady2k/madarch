import { GlobalRegistrator } from "@happy-dom/global-registrator";
import "../plugins/ui/theme-default/src/browser.ts";

if (typeof globalThis.document === "undefined") {
  const keys = [
    "fetch",
    "Request",
    "Response",
    "Headers",
    "Blob",
    "File",
    "AbortController",
    "AbortSignal",
    "ReadableStream",
    "WritableStream",
    "TransformStream",
  ] as const;
  const native = keys.map((key) => [key, globalThis[key]] as const);
  GlobalRegistrator.register();
  for (const [key, value] of native)
    Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
}
