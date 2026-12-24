import path from "node:path";
import { readJson } from "./scan.ts";

export const LOCALE_FILE = /^(?:plugins\/[^/]+|packages\/contracts)\/[^/]+\/locales\/([^/]+)\.json$/;
export function isLocaleDictionary(root: string, file: string, tag: string): boolean {
  try {
    Intl.getCanonicalLocales(tag);
    const dictionary = readJson(path.join(root, file));
    return Object.entries(dictionary).every(([key, value]) => key.trim() !== "" && typeof value === "string");
  } catch {
    return false;
  }
}
