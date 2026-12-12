# Publish verified Statkeeper revisions and recover lost acknowledgements

- Status: accepted
- Date: 2026-12-12

The English and French workbench publishes the first verified revision through
[SI-06](../statkeeper-interfaces.md#si-06--transactional-publication-acceptance).
The server binds the actor and selected Game. It serializes command identity, reads the
session and receipt, then requires current authority for a fresh publication. Under the Game
lock it checks the competition anchor, eligible memberships, pinned verification, recomputed
projection and saved line expectations. Existing sessions take their completed Game's current
anchor during migration. Newly created sessions pin it at preflight.

The immutable snapshot retains the canonical ledger and projection as verified. Its source
identifies the verification with the projector, hashes, warnings and reconciliation. The
transaction converts or creates confirmed appeared lines, retains unknown manual DNP history,
and links values to immutable contributing events. It records any required score discrepancy
acceptance, audits each changed line, advances the ledger once and commits the receipt with the
published session. The official score remains independent. Member points come from the pinned
semantic role on the configured surfaces. Partial subtotals are labeled and excluded from rank,
totals and averages. Historical manual entries keep their existing semantics.

The workbench retains the original publication request in tab session storage until a definite
response. **Check publication** reconciles under the same command lock. A matching receipt
acknowledges the original publication, including after assignment revocation. A fresh workbench
read requires current access. An absent receipt permits only the same request after all checks.
A failed canonical read or cache invalidation keeps reconciliation pending. Cache refresh runs
after commit and can repeat on receipt replay.

Member video navigation and reopening a published revision for correction remain separate slices.
