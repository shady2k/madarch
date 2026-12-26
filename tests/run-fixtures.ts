import { runUiOwnershipFixtures } from "./ui-ownership.fixtures.ts";
import { runAiBoundaryFixtures } from "./ai-boundary.fixtures.ts";
import { runAppsBoundaryFixtures } from "./apps-boundary.fixtures.ts";
import { runEntityRuntimeBoundaryFixtures } from "./entity-runtime-boundary.fixtures.ts";
import { runFillBoundaryFixtures } from "./fill-boundary.fixtures.ts";
import { runOwnerBoundaryFixtures } from "./owner-boundary.fixtures.ts";
import { runG1ToG4Fixtures } from "./g1-g4.fixtures.ts";
import { runG5AndG6Fixtures } from "./g5-g6.fixtures.ts";
import { runSdkBoundaryFixtures } from "./sdk-boundary.fixtures.ts";
import { runTokenBoundaryFixtures } from "./token-boundary.fixtures.ts";
import { runUiArchitectureFixtures } from "./ui-architecture.fixtures.ts";
import { runUiImportBoundaryFixtures } from "./ui-import-boundary.fixtures.ts";
import { runUiKitGuardsFixtures } from "./ui-kit-guards.fixtures.ts";
import { runUiKitVisualGuardFixtures } from "./ui-kit-visual-guard.fixtures.ts";
import { runUiTypographyFixtures } from "./ui-typography.fixtures.ts";
import { runWorkspacePolicyFixtures } from "./workspace-policy.fixtures.ts";

const g1ToG4Pairs = await runG1ToG4Fixtures();
const g5AndG6 = await runG5AndG6Fixtures();
const uiArchPairs = runUiArchitectureFixtures();
const totalPairs = g1ToG4Pairs + g5AndG6.pairs + uiArchPairs;
if (totalPairs === 0 || g5AndG6.guards === 0) throw new Error("Fixtures did not execute");
console.log(
  `All ${String(totalPairs)} paired G1-G6 + UI-architecture fixtures passed (${String(g5AndG6.guards)} parse-error guard)`,
);
console.log(`Fill boundary fixtures passed (${String(runFillBoundaryFixtures())} negative files)`);
console.log(`AI boundary fixtures passed (${String(runAiBoundaryFixtures())} negative cases)`);

console.log(`UI import boundary fixtures passed (${String(runUiImportBoundaryFixtures())} pairs)`);
console.log(`UI Kit visual guard fixtures passed (${String(runUiKitVisualGuardFixtures())} pairs)`);
console.log(`UI Kit guards fixtures passed (${String(runUiKitGuardsFixtures())} cases)`);
console.log(`UI typography fixtures passed (${String(runUiTypographyFixtures())} cases)`);
runAppsBoundaryFixtures();
runEntityRuntimeBoundaryFixtures();
const sdk = runSdkBoundaryFixtures();
console.log(`SDK boundary fixtures passed (${String(sdk.pairs)} pairs, ${String(sdk.special)} special checks)`);
runTokenBoundaryFixtures();
console.log(`Owner boundary fixtures passed (${String(runOwnerBoundaryFixtures())} negative cases)`);
runWorkspacePolicyFixtures();

await runUiOwnershipFixtures();
console.log("UI ownership fixtures passed");
