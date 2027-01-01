/**
 * Shared browser platform modules. Seeding, bundling externals, and the HTML
 * import map consume this list so module identities cannot drift.
 */
export const PLATFORM_MODULES = [
  "react",
  "react/jsx-runtime",
  "react/compiler-runtime",
  "react-dom",
  "react-dom/client",
  "@madarch/contract-ui",
  "@madarch/contract-i18n",
  "@madarch/contract-localization",
] as const;

export type PlatformModule = (typeof PLATFORM_MODULES)[number];

export const PLATFORM_RUNTIME_PATH = "/platform/runtime.js";

export const PLATFORM_IMPORT_MAP: Readonly<Record<PlatformModule, string>> = {
  react: "/platform/react.js",
  "react/compiler-runtime": "/platform/react-compiler-runtime.js",
  "react/jsx-runtime": "/platform/react-jsx-runtime.js",
  "react-dom": "/platform/react-dom.js",
  "react-dom/client": "/platform/react-dom-client.js",
  "@madarch/contract-ui": "/platform/madarch-contract-ui.js",
  "@madarch/contract-i18n": "/platform/madarch-contract-i18n.js",
  "@madarch/contract-localization": "/platform/madarch-contract-localization.js",
};
