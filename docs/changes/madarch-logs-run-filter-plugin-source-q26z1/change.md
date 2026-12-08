# A run filter on the Logs page answers the run's plugin and agent logs

Change: madarch-logs-run-filter-plugin-source-q26z1
Base: 783d5611992d04cf75c64586943329959fad1a34
Tasks: madarch-logs-run-filter-plugin-source-q26z1
Kind: no-behavior

## Intent

The Logs page reads every log madarch keeps through one route, and offers the runs behind a store's traces as one
filter beside the sources. A run keeps its plugin standard error and its agent exchanges in the folders
`traces/RUN.plugins` and `traces/RUN.agents` of the store, and the read took the folder's whole name as the run id. So
the filter dropped every row of those two sources: a read of the run's own id with the source `plugin` answered no
entry and scanned 0, while the same rows were there without the run filter, and the filter's own list offered
`RUN.plugins` and `RUN.agents` as runs a reader could pick.

A name under the store's traces folder now yields its run through one rule, read by the entries, by the filter and by
the list of runs alike: a folder names the run its trace names, and a name that leaves no run behind — a folder called
`.plugins` — belongs to no run rather than to an empty id. The run filter therefore answers the run's own plugin and
agent rows, and the list offers the bare run ids, sorted and without duplicates.

Found while walking the acceptance of the reader's stop reason (U1) on `main` `783d56119`.

## Out of scope

The sources the page reads, the shape of an entry, the spans and the reader's language are unchanged; so is the store's
layout — the folders keep their names, and only the read names the run from them. No requirement changes.

## Rationale

Kind `no-behavior`: the requirement already asks the page to read each plugin run's standard error and each agent
unit's exchange, and its filter to name a run beside the source. The read simply failed to answer the run the reader
chose for those two sources. One rule for the run of a trace name is what keeps the filter, the list and the rows
agreeing: a second rule beside the two loops is how the folder's name leaked into the run id in the first place.

## Preserved contracts

- product-wiki/logs: the page still reads every log madarch keeps through one route, each plugin run's standard error stands beside the run's trace and each agent unit's exchange with it, and the run is one of the viewer's filters — the scenario `logs-page-filters` names a run beside a source, a level and a window, and this change makes the rows of `plugin` and `agent` answer that choice.

## Coverage

- product-wiki/logs: test

## Where it is seen

Kind: screen
Place: the Logs page of a served product's wiki (`/p/logs`), with the run filter and the source filter set
Mockup: docs/changes/madarch-64o5.88/mockups/logs-1440-light.png

1. A person opens the Logs page of a product whose run kept plugin output and an agent exchange, picks that run in the
   run filter and then the source `plugin`: the plugin's own lines of that run stand in the list, and another run's
   lines do not.
2. The same person picks the source `agent`: that run's exchange stands. The run filter offers run ids as the page
   names runs elsewhere, never a folder's name.

## Blocking questions

None.

## DONE WHEN

- A read of one run with the source `plugin` and a read with the source `agent` answer that run's rows and no other
  run's, and the list of runs answers bare run ids, sorted and without duplicates.
