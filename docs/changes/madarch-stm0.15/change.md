# An agent's authorization is one check over the host's places, shared by the probe and the wiki

Change: madarch-stm0.15
Base: 5f3bb2ce016ee85f1ace254b11b3e6fe86528233
Tasks: madarch-stm0.15
Kind: behavior

## Intent

The plan of ALX-2178 (PR 1, section 5) asks for one readiness check of Claude
Code, shared by the two surfaces that show it. Until now the ACP probe and the
wiki's agent offers both answered "signed in" or "not signed in" by the presence
of `~/.claude/.credentials.json` alone. A person who pays with a key instead of
a subscription, or whose Claude Code takes its key from an `apiKeyHelper`, was
told the agent had no sign-in while it would have run: the check knew one place
of the host and not the others.

This change makes the readiness check one function of the catalogue's places,
and both surfaces ask it of the same host home and the same environment the
adapter is started with:

- the sign-in file, under `CLAUDE_CONFIG_DIR` when the environment names that
  folder and under `~/.claude` otherwise, checked only for being there;
- `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` in the adapter's environment;
- the top-level `apiKeyHelper`, or either of those two names under `env`, in the
  host's `settings.json` and `settings.local.json` in that folder.

The answer is `configured`, `missing` or `unknown`, with a safe label of the
signal that answered — a file's path or a variable's name, never a value. An
agent whose store madarch does not know still answers `unknown` rather than a
guess, and an agent whose only store is a file still answers by that file.

Nothing is read out and nothing is run. The credentials file is only stat'ed;
the settings files are parsed as JSON with a narrow shape check and never
logged; `apiKeyHelper` is recognised by its name and never executed; a file that
cannot be read answers `unknown` and never hides another valid signal; and a
repository's own `.claude/settings.json` is never consulted, because the path is
built from the host home or `CLAUDE_CONFIG_DIR` alone.

## Rationale

The owner's plan for PR 1 asks that both surfaces use one check relative to the
effective host home and the adapter's environment, that launchability and
authorization stay separate questions, and that no secret be read, no helper
executed and no repository settings trusted. An agent that is installed but not
authorized must stay visible, with what is missing beside it, rather than be
hidden from the choice.

## Out of scope

- The rest of PR 1: the compact `graph_schema`, the typed `submit_result`, the
  loop breaker, the token policy and the soft budget pause, `agent_usage` in the
  graph, and the `exchange` record. Each lands in its own commit under the same
  change record.
- An authorization check for agents whose store madarch does not know (omp,
  prime-agent, pi, OpenCode): they keep answering `unknown`.
- Reading, validating or executing anything a person's settings file names.

## Changes to requirements

- product-wiki/acp-agent: the probe reports whether each agent's authorization is
  configured, from the places the catalogue declares for it, with the sign-in
  file's presence, the adapter environment's two names, and the host settings'
  `apiKeyHelper` or `env` names; the wiki's offers ask the same check of the same
  places, and both answer `configured`, `missing` or `unknown` with a safe label
  of the signal, never a secret and never a run helper.

## Preserved contracts

None.

## Coverage

- product-wiki/acp-agent: test

## Where it is seen

Kind: screen
Place: the wiki's prepare page and settings page, and `madarch fill --probe-acp`
Mockup: docs/prototypes/agent-authorization.html

1. A person opens the prepare page of a product on a machine where Claude Code's adapter is installed and its own settings name an `apiKeyHelper`: the Claude Code card is enabled and says its authorization is configured, where it was found.
2. The same machine without the helper, without a credentials file and without the two environment variables: the card is disabled and names what is missing, in the same sentence the probe prints.
3. A person runs `madarch fill --probe-acp`: each agent's block names its authorization as configured, missing or unknown, with the file or variable that answered, and no secret appears in the report.

## Blocking questions

None.

## Design and decisions

`acpAuthState` in `src/fill/acp-probe.ts` is the one check. The catalogue names
which check an agent asks (`auth: 'claude-host'` for Claude Code) and the names
of its environment variables (`apiKeyEnvs`); `claudeAuthState` reads the host's
places, and the plain file check answers for every other agent whose login store
the catalogue names. `probeAcpAgents` and `src/knowledge/agents.ts`'s `offers`
both call it with the host home and the adapter's environment, so the two
surfaces cannot drift. `AgentOffer` carries `auth`, `authSource` and
`authDetail` in place of `login` and `loginDetail`.

## Acceptance evidence

`bun run check` is clean (tsc, the architecture check, the UI check, the catalog,
workflow, slow-test, quarantine and test checks; 495 listed violations, none
new). `cd wiki/app && bun run check && bun test && bun run build` is clean
(266 cases). The two files this change owns ran on the box's PostgreSQL:
`test/fill-acp-probe.test.ts` and `test/knowledge-agents-offers.test.ts`, 31
cases, 0 failures. The cases prove the sign-in file, both environment names, the
top-level helper and the `env` names, `CLAUDE_CONFIG_DIR`, a broken settings
file answering `unknown` without hiding a valid signal, a repository's settings
being ignored, and sentinels that the helper never ran and that no secret value
appears in the answer.

## DONE WHEN

The probe and the wiki's agent offers answer an agent's authorization with one
check of the host's places — the sign-in file, the adapter's two environment
names, and the host settings' `apiKeyHelper` or `env` names — as `configured`,
`missing` or `unknown` with a safe label of the signal, never reading a secret,
never running a helper, and never consulting a repository's settings; and the
tests of both surfaces prove it.
