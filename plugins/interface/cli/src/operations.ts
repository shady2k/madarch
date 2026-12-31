import type { CliResult } from "./types.ts";
import type { Command } from "commander";
export function actions(program: Command, save: (value: CliResult) => void) {
  return (name: string, desc: string, run: (...args: string[]) => CliResult | Promise<CliResult>, hidden = false) =>
    program
      .command(name, { hidden })
      .description(desc)
      .action(async (...args: string[]) => {
        save(await run(...args));
      });
}
