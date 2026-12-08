# Separate Statkeeper and League Ownership Internally

- Status: accepted
- Date: 2026-12-08

## Context

The operator workbench is implemented inside Courtside. The user approved the ownership
recommendations in the [step-1 assessment](../../docs/statkeeper-ownership-assessment.md): keep the
capture-and-review product together, distinguish it from League operations, and define internal
interfaces before extracting code. This decision ratifies that ownership, not a separate service
or repository and not the implementation of deferred Statkeeper features.

## Decision

Courtside League owns competition identity, Game lifecycle and official results, roster eligibility,
standings, authoritative Player Stat Lines, and member statistics. Statkeeper owns capture sessions,
participation declarations, possession, occurrences/events, evidence bindings, correction lineage,
coverage, review, deterministic projection, and future verification/publication orchestration.
Statkeeper cannot change official scores or make their acceptance depend on captured statistics.

The three approved shared-boundary decisions are:

1. **Profiles:** Statkeeper owns profile validation, immutable versions, action expansion, and
   interpretation. Configuration remains League-owned; only current League Administrators activate
   a version. The League's active pointer and immutable version creation commit together. Existing
   sessions keep their pinned version. There is no second profile store or mandatory global catalog.
2. **Media:** Courtside owns stable Media identity and Game association. Statkeeper owns playback
   interaction, automatic timestamp capture, and evidence bindings. Provider-specific mechanics stay
   in adapters. The existing one-canonical-YouTube-timeline scope remains; this decision creates no
   gallery, upload, transcoding, replacement/remapping workflow, or duplicate media identity.
3. **Publication:** Statkeeper coordinates publication; League statistics owns acceptance into
   existing authoritative Player Stat Lines. All Publication records, contribution mappings,
   stat-line/value changes, session changes, audits, and the receipt commit in one transaction.
   Separate commits or asynchronous synchronization are not substitutes for that guarantee.

Courtside continues to own identity resolution, role grants/revocations, member admission, and shared
transaction/audit/receipt infrastructure. Statkeeper checks current scoped permissions rather than
copying authorization into a session. A publication permission does not grant manual-points or
competition-administration permissions.

## Consequences

- [The interface specification](../statkeeper-interfaces.md) is the step-2 design proposal. Its exact
  port shapes are separately reviewable; accepting this decision does not claim they are implemented.
- Keep one application, database, authentication system, and deployment. Domain services remain
  independent of concrete adapters and delivery code. No public API or compatibility promise across
  repositories is introduced.
- Do not export the internal expanded-event ledger append service as a new entry point; retain the
  authorized command boundary specified by Decisions 0022, 0024, and 0025.
- Preserve existing command identities, canonical bytes/hashes, projector identity, transactions,
  snapshots, and all capture-experience invariants. Directory moves alone change none of these.
- Verification, publication/recovery, member evidence navigation, model work, and all other deferred
  features remain deferred. Standalone attach/split/merge remains governed by Decision 0021.
- Statkeeper remains a workspace inside Courtside. Introduce each internal operation with the
  delivery slice that needs it and test the behavior at that boundary. Existing workflows can
  continue to use their current services until a slice requires the interface.
