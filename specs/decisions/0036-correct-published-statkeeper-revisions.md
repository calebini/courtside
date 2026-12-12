# Correct and republish Statkeeper revisions

- Status: accepted
- Date: 2026-12-12

An authorized operator can begin one correction from the latest Publication in the existing
Capture Session. Opening and discarding a correction each check the expected Publication and
ledger version, advance the ledger once, and append an audit and a command receipt. An identical
retry acknowledges the original transition. Refreshing the workbench requires current access.

The working revision starts in review with the published occurrences, participation, possession
and coverage. Require a fresh coverage review and verification. Voiding published evidence
requires a reason. Discard restores the published working revision and leaves the discarded
history available for audit. Later edits use the published predecessor and never reuse discarded
revision numbers or occurrence identities.

[Publication](0034-publish-statkeeper-revisions.md) checks the previous Publication and verified
line versions under lock. A successful correction links a new immutable Publication to its
predecessor, updates line versions, records prior and replacement values, and switches the
[member statistics and evidence](0035-deliver-member-statkeeper-evidence.md) together at commit.
Publication recovery uses the same command identity. The official Game result stays unchanged
and manual entry stays closed.

When an appearance is withdrawn, preserve the Player/Game line identity and earlier values.
The new Publication has no values or contributions for that Player. Members see no current
stat line for the absence. A later reinstatement reuses the line identity.
