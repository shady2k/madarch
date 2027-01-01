import { packArchifyVendor } from "./vendor.ts";

export function embeddedArchifyVendor(): string {
  if (Bun.main !== "") return "";
  return packArchifyVendor();
}
