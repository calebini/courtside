# Persist generic Player Stat Values

- Status: accepted
- Date: 2026-12-12

Keep one Player Stat Line per Game and Player. Existing lines and new manual entries default
to `manual_points` with their nullable points, partial completeness and independent verification.
The migration preserves line identities, versions, timestamps, audits and receipts.

A `statkeeper` line uses its current Publication ID and clears legacy points. The immutable
source row ties this ID to the Game, Capture Session, pinned Profile Version and verified ledger
version. Each Publication has its own append-only value set. A value has a stable ID for future
contribution mappings and a unique Statistic key within its line and Publication.

At commit the line must belong to an appeared participant and contain every projected Statistic
from the pinned profile exactly once. Only statistics visible on the member Game log or box score
determine line completeness. Complete totals and partial subtotals use nonnegative safe integers,
including zero. The storage representation of `not_recorded` requires null. Initial publication
requires reviewed complete or partial values under the [delivery contract](../statkeeper-initial-delivery.md#generic-player-stat-values).

The first committed publication source closes manual entry for the entire Game. Verification
alone keeps manual entry available. Existing accepted manual commands retain receipt replay.
The future publication transaction owns creation of the source alongside the snapshot, line
changes, contribution mappings, audits and receipt under [SI-06](../statkeeper-interfaces.md#si-06--transactional-publication-acceptance-future-delivery).
