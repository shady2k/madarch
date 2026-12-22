import { registerLocalization } from "@madarch/contract-localization";
import { bootLocalization } from "./browser.ts";
registerLocalization({ start: bootLocalization });
