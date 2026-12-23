import type { Plugin } from "@madarch/plugin-api";
import { cappedInteger, closedEmpty, nonEmptyString, optionalId, positiveInteger } from "./generated.ts";

const PRECOMPILED = [closedEmpty, optionalId, nonEmptyString, positiveInteger, cappedInteger] as const;

/** @public */
export function createContractValidator(): Plugin {
  return {
    manifest: {
      id: "contract-validator",
      requires: [],
      provides: [],
      description: `Strict contract validator skeleton (strict/boundary modes, ${String(PRECOMPILED.length)} precompiled closed-profile schemas).`,
    },
    setup() {},
  };
}
