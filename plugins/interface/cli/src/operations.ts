import type { CliResult } from "./types.ts";
import type { Command } from "commander";
export function actions(program: Command, save: (value: CliResult) => void) {
  return (name: string, desc: string, run: (...args: string[]) => CliResult | Promise<CliResult>) =>
    program
      .command(name)
      .description(desc)
      .action(async (...args: string[]) => {
        save(await run(...args));
      });
}
