# A fill's explicit token cap counts what the provider bills, and the run card says when it stopped the run

Change: madarch-fe8qh
Base: 29f35880afd473e13458619c525b603db5baa8b5
Tasks: madarch-fe8qh
Kind: no-behavior

## Intent
A fill pressed with `tokenCap: 300000` on the stand ran one `domain` turn that
reported 1 249 431 tokens — 18 631 input, 11 921 output and **1 218 879 cached
read** — and the run was not stopped by the cap: it ended `completed_partial` on
the agent's own answer bound. The cap counted input, output and cache writes and
never cache reads, so a turn whose cost is dominated by the provider's cached
reads slipped through it by four times.

The explicit run cap now counts the reported total, cache reads included, with
a streamed estimate standing for the text in flight until a usage report
replaces it. The run's projection carries the cap it was pressed with and the
bounds it crossed, and the run card states the stop in the reader's words —
"Run token limit reached. Recorded usage: 1 249 431 of 300 000 tokens." — with
the retry action a stopped run already offers.

## Out of scope
The plugin's manifest bound and the wiki's soft "pause after N tokens" setting:
`cappedTokensOf` and the pause path keep counting input, output and cache writes
alone, and their words are unchanged. The shape of the provider's usage report,
the meters that produce it, and what a provider bills. A turn that reports its
usage only when it ends is still discovered after that turn: the cap is a bound
on what has been reported, stated as such in the CLI's own help.

## Rationale
The cap exists so a smoke run does not spend more than a person allowed, and
what a provider bills is the reported total, cache reads included. A bound that
ignores the largest term bounds nothing. The discovery after a turn ends is a
property of the protocol, not of this bound, so the help text and the run card
say the number that was recorded rather than pretending a turn can be stopped
mid-report.

## Preserved contracts
- fill-orchestrator/completion: the run still ends `completed_partial` with what it covered, keeps everything it already published, and a stopped unit is worked again by a retry; only the reason the run stopped is named.
- product-wiki/internationalization: the run card's new sentence comes from the reader's locale, in both languages, and the agent's own reported numbers are formatted for that locale.

## Coverage
- fill-orchestrator/completion: test, static
- product-wiki/internationalization: test, static

## Where it is seen
Kind: command
Place: the fill's explicit token cap, given as `--token-cap` to the fill command or as `tokenCap` to the wiki's fill press, and the card of the run it stopped

1. Press a fill with `--token-cap 300000`, or the wiki's press with the same field, and let its agent turn report more than that: the run stops with the cap as its reason instead of running on.
2. Open the run's card: it reads "Run token limit reached. Recorded usage: 1 249 431 of 300 000 tokens.", with both numbers from the run's own report, and offers a retry.
3. Press the same fill without a cap: nothing about its cost or its ending changes.
