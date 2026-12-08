/**
 * The role a command line names, and the command line without it (madarch-8bdc.9, ALX-3176):
 * `--role fill` runs the fill role and nothing else, `--role api` the api role alone.
 *
 * One reader, because two places answer the same question: the entry
 * (`scripts/madarch.ts`) labels the process's start-up with the role, and the
 * dispatcher (`src/product/cli.ts`) acts on it. The two drifted once — a reader
 * that took `--role=fill` for the role named the label `fill` while the
 * dispatcher, which asks for the word `--role`, ran no fill role at all. The
 * word is the dispatcher's: exactly `--role` standing as a word of its own,
 * followed by the role's word, wherever it is written. `--role=fill` is not one,
 * and a flag of some subcommand is never read here.
 */
export interface RoleWord {
  /** The word after `--role`, which the dispatcher refuses unless it is `api` or `fill`. */
  readonly role: string | undefined;
  /** The command line without the `--role` word and the word after it. */
  readonly rest: readonly string[];
}

/** The `--role` word of a command line, or nothing when it names no role. */
export function roleWordOf(args: readonly string[]): RoleWord | undefined {
  const at = args.indexOf('--role');
  if (at === -1) return undefined;
  return { role: args[at + 1], rest: args.filter((_, index) => index !== at && index !== at + 1) };
}
