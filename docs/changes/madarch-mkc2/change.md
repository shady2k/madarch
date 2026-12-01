# Windows process snapshots tolerate larger output

Change: madarch-mkc2
Base: c0b9f318355e224541c001fd815f2c5ce0fe48e7
Tasks: madarch-mkc2
Kind: no-behavior

## Intent

Windows process snapshots include full command lines. The default PowerShell output buffer can overflow on a large snapshot, and an overflow during termination must not be mistaken for a failure to start and retried with another PowerShell.

## Out of scope

Process selection and termination semantics remain unchanged.

## Rationale

Kind `no-behavior`: the existing stop contract remains; the fix permits larger snapshots and avoids repeating a termination that may already have run.

## Preserved contracts

None.

## Coverage

None.

## Where it is seen

Kind: internal
Place: Windows daemon stop
Reason: process enumeration and termination are internal operations.

## Blocking questions

None.

## DONE WHEN

- PowerShell process snapshots use a larger explicit buffer.
- An `ENOBUFS` error after starting termination does not cause a second termination attempt.
- Regression tests cover both cases.
