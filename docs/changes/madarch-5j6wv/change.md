# A fill whose planning throws settles in failed, and the update watcher reads the product's own agent

Change: madarch-5j6wv
Base: 0ef5e5b0ffbedbcb2d71c915d7240fcd501d290d
Tasks: madarch-5j6wv
Kind: no-behavior

## Intent

Two defects kept a run on the stand for ever in `planning/queued`. A throw from the planner escaped `run`
with no terminal transition, so the run record stayed `final: false` and counted the product busy. And the
automatic update watcher decided `enabled` from the process's own home rather than from the product store's
saved writing agent, so a stand started with its own home could start a run that was certain to fail.

The change settles a planning throw through the existing fail transition, recovers `created` and
`planning` runs left by an earlier crash inside the same write fence, and gives the watcher and the pressed
fill one source of the agent choice. The machine-local wizard reader is removed with it.

## Out of scope

- The run FSM's states, transitions and guards: a planning throw takes the existing `process-ended` fail
  transition, and `claim-lapsed` still writes nothing.
- What a fill plans, admits, attempts and publishes: the plan of a healthy run is the same.
- The wiki's agent settings page and the offers probe: the choice is still `writer.json`, entry for entry.

## Rationale

On the stand (binary `11bd49bf8`) the automatic update run `update-madarch-4553e4a8fc0d` started,
`planPluginTurns` failed with `the fill leaves … to an agent, and none is chosen`, and the record stayed at
`state: planning`, `phase: queued`, `final: false`, `finishedAt: null`; the header showed
`Идёт заполнение · 0 из 0` on every page and `fills.activity` counted the product busy, so no new fill could
start. `test/daemon-fill-failure.test.ts` was red before the fix on `11bd49bf8` (`0 pass, 3 fail`) and
pins the fixed answer: record `failed`, `final: true`, `finishedAt`, activity no longer active, a live
`fill-runs` claim preserved by recovery, and a watcher on a custom products home starting only the product
whose store selects an agent.

A run settled by a refusal keeps the reader's own message shape — the refusal's code in front of its reason
(`fill-orchestrator/unit-in-another-run: …`), the same words `refusalWords` gives a refusal the caller reads
— so the terminal record still says what to fix.

## Preserved contracts

- fill-orchestrator/cancel: a run that ends without publishing leaves a terminal record with its cause, `final: true`, `finishedAt`, and releases the product's chain.
- fill-orchestrator/recovery: a run left behind by a crash is worked again, and a run another live process still holds is not taken over.
- fill-orchestrator/host: the background server starts and watches fills from the product store's own settings, the same ones a pressed fill reads.

## Coverage

- fill-orchestrator/cancel: test
- fill-orchestrator/recovery: test
- fill-orchestrator/host: test

## Where it is seen

Kind: internal
Place: `src/fill/orchestrator-host.ts`, `src/product/daemon-fills.ts`, `src/product/daemon.ts`, `src/product/fill-updates.ts`, `src/knowledge/agents.ts`
Reason: the change ends a run that cannot plan and makes the automatic watcher read the product's own agent.

1. Start a fill whose agent is not chosen: the record is `failed`, `final: true`, with the original cause,
   and `fills.activity` no longer lists the product.
2. Restart beside a `created` or `planning` run of an earlier crash: the run is recovered; a run held by a
   live `fill-runs` claim is left alone.
3. Start the daemon on a products home whose `$HOME/.config/madarch/fill-agent.json` names an agent: only
   the product whose store selects an agent starts an update run.

## Blocking questions

None.
