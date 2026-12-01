# The daemon's plugin cgroup layout is made before the api role starts

Change: madarch-hwke
Base: 9174623794506cbe061b7425a3d9c917f55afa54
Tasks: madarch-hwke
Kind: no-behavior

## Intent

The plugin sandbox bounds every plugin in a cgroup of its own, under a folder that hands cpu, memory
and pids to its children. When the daemon starts in a delegated cgroup v2 scope — the shape
`madarch start` uses, and the shape `systemd-run --scope` gives — the launcher stays beside the api
role for as long as it serves, and cgroup v2 refuses to hand controllers on from a cgroup that holds
a process: the layout was never made, the start logged `EBUSY`, and the machine ran its plugins
without the limits the sandbox is for (madarch-hwke, ALX-1720's scope walkthrough).

The launcher now makes the layout before it spawns the role, so no process of the start stands in
the scope root when its controllers are handed on, and the role is told in `MADARCH_CGROUP_ANSWER`
that the layout was made or why it could not be: it makes none of its own and repeats no refusal the
launcher already printed.

## Out of scope

The plugin sandbox's own bounds, its confinement and the plugin protocol, which this change leaves
as they stand. A role started on its own — `madarch --role api`, a test process — keeps making the
layout itself. On a fresh home without cgroup delegation, Fill is refused until the operator explicitly chooses unconfined mode.

## Rationale

Kind `no-behavior`: the requirements do not change. A plugin is still bounded in a cgroup of its
own, the daemon still serves every product of its home, and the sandbox still refuses in plain words
on a machine that delegates nothing. What changes is where the layout is made — the launcher, before
the spawn, instead of the role after it — and that the answer travels to the role in its
environment, so a refusal is printed once.

## Preserved contracts

- server/serves-wiki: the daemon still starts its api role in the home it is given and serves every product's wiki; only the cgroup the start stands in changed, and a host that delegates no cgroup starts exactly as before.

## Coverage

- server/serves-wiki: test

## Where it is seen

Kind: internal
Place: the daemon's own log at start, and the plugin sandbox the daemon hands its fills
Reason: the change is where the start makes its cgroup layout, so a reader of the wiki sees nothing new; what a person can observe is that the start no longer prints the `EBUSY` refusal and that plugins run under the limits the sandbox names.
1. A person starts the daemon in a delegated scope on a Linux machine: the start prints no cgroup refusal, and the plugin cgroups under the scope's `plugins` folder are bounded by cpu, memory and pids.
2. A person starts the daemon on a machine that delegates no cgroup: the start still says why plugins run without the sandbox's limits, once.

## Blocking questions

None.

## DONE WHEN

- The launcher of `serve`, `daemon-serve` and `demo` makes the plugin cgroup layout before it spawns the api role, and no process of the start stands in the delegated scope root when the controllers are handed on.
- The api role inherits the layout (`MADARCH_PLUGIN_CGROUP` naming `<scope>/plugins`) and makes none of its own, and a refusal the launcher printed is not printed again by the role.
- A role started on its own, and a machine that runs plugins unconfined, keep their present behaviour.
- `test/daemon-cgroup-launcher.test.ts` reads the kernel's answer: both processes of a start in a child cgroup of the delegated folder stand in that child's `daemon` cgroup with cpu, memory and pids handed on in both folders, and the same write is still refused with `EBUSY` while a process stands in the cgroup.
