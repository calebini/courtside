# Link published Game statistics to video for League members

- Status: accepted
- Date: 2026-12-12

The English and French member Game log and box score use
[SI-07](../statkeeper-interfaces.md#si-07--published-evidence-projection). Each selection reads
current League membership, the eligible Player line, the current Publication and its mapped
events in one read-only snapshot. The pinned Profile Version controls localized labels and
visibility separately for each view. Reject hidden and mismatched targets before checking the
expected Publication. Ask members to refresh a stale selection.

The member view lists contributing plays in video order, including increments, Period and
clock annotations. It reads the published occurrence revision even while a correction is open.
Private notes and review history stay internal. Preserve coverage labels when no play contributes
and leave manual points unlinked.

Selecting a play loads one embedded player and seeks to the recorded millisecond offset.
The separate YouTube link starts at the containing second. Both use the saved Media reference.
Playback failure keeps the statistic and play details visible and allows a retry. The provider
URL is derived at presentation time. Courtside membership governs access to this view only.

This delivery adds no public Player data, replacement publication or new Season aggregates.
