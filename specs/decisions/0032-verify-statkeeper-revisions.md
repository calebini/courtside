# Verify a reviewed Statkeeper revision

- Status: accepted
- Date: 2026-12-11

The English and French workbench lets a current League Statkeeper or League Administrator verify
the working revision in one action. Verification requires the expected ledger version, a session
in review, and a valid projection ready for verification. A participation correction makes the
previous coverage stale. Every group must have a current complete or partial declaration.
Verification retains scoring discrepancies and other review warnings for publication.

Verification locks the session and ledger, then the Game to stabilize the official score and the
League stat-line targets. It advances the ledger once. The verification references the original
coverage basis and carries its declarations forward to the verified ledger version. The next
material edit makes that coverage stale. Operational progress has its own version.

An append-only verification attests each current occurrence revision by ID, including voids.
The projector reads that attestation alongside the immutable capture payload. A replacement has a
new revision ID and starts recorded. The accepted transaction saves the verifier, time, projector
identity, hashes of the resulting ledger and projection, warnings, reconciliation, and one expected
stat-line identity and version (or explicit absence) per eligible player. The command receipt and
session audit commit with the verification. An identical retry acknowledges the original command.

Publication owns changes to member-visible statistics.
