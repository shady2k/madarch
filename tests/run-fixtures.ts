import { runFillBoundaryFixtures } from "./fill-boundary.fixtures.ts";
import { runAppsBoundaryFixtures } from "./apps-boundary.fixtures.ts";
import { runG1ToG4Fixtures } from "./g1-g4.fixtures.ts";
import { runG5AndG6Fixtures } from "./g5-g6.fixtures.ts";

const g1ToG4Pairs = runG1ToG4Fixtures();
const g5AndG6 = runG5AndG6Fixtures();
const totalPairs = g1ToG4Pairs + g5AndG6.pairs;
if (totalPairs === 0 || g5AndG6.guards === 0) throw new Error("Fixtures did not execute");
console.log(`All ${String(totalPairs)} paired G1-G6 fixtures passed (${String(g5AndG6.guards)} parse-error guard)`);

runAppsBoundaryFixtures();
console.log(`Fill boundary fixtures passed (${String(runFillBoundaryFixtures())} negative files)`);
