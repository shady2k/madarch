import { graphRow } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "./entity-test-operations.ts";

export const applyEvidence = defineEntityTestOperation("graph.apply-evidence", graphRow);
