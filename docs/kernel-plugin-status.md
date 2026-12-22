# Kernel plugin status

`kernel.plugins()` returns a new array of status snapshots from the current
activation. Staged replacements are not visible before publication. Each item has:

- `id`: the plugin's manifest ID.
- `state`: `pending`, `loading`, `active`, `failed`, `unloading`, or `disposed`.
- `missingRequires`: for `pending`, the unmet requirements, formatted as
  `name@minimumVersion` (`1.0.0` for an unversioned declaration); otherwise `undefined`.
  Incompatible declared provider versions still reject activation during graph validation.
- `errors`: startup and cleanup errors from that plugin, or `undefined` if none
  were recorded. These values are for trusted host diagnostics, not public logs.

Watch `plugin.status` in `kernel.observability.logs` for transitions. Its fields
include `plugin`, `previous` and `state`. Unlike the snapshot, the journal also
records staged and retiring fibers. A failed start still rejects and rolls back:
watch the journal for `failed`; the final snapshot is `disposed` with the errors.
`kernel.health()` keeps its existing shape and checks, including required
published services. `Plugin` still has one entry point (`setup`), with cleanup
registered through reversible effects.
