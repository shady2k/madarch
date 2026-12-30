import * as ContractI18n from "@madarch/contract-i18n";
import * as Localization from "@madarch/contract-localization";
import * as React from "react";
import * as ReactJsxRuntime from "react/jsx-runtime";
import * as ReactCompilerRuntime from "react/compiler-runtime";
import * as ReactDom from "react-dom";
import * as ReactDomClient from "react-dom/client";
import * as ContractUi from "@madarch/contract-ui";
import type { PlatformModule } from "./platform.ts";

/**
 * Single browser-side module table seeded into `/platform/runtime.js`.
 * Every UI plugin built with `PLATFORM_MODULES` as `external` resolves against
 * these exact instances so hooks and Radix portals share one React runtime.
 */
export const __modules: Readonly<Record<PlatformModule, unknown>> = {
  react: React,
  "react/compiler-runtime": ReactCompilerRuntime,
  "react/jsx-runtime": ReactJsxRuntime,
  "react-dom": ReactDom,
  "react-dom/client": ReactDomClient,
  "@madarch/contract-i18n": ContractI18n,
  "@madarch/contract-localization": Localization,
  "@madarch/contract-ui": ContractUi,
};
