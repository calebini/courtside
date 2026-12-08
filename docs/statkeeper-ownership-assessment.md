# Statkeeper / League Ownership Assessment

- Date: 2026-10-28
- Inspected baseline: `f101bc5488df02c35fed0a0cd6802726a786705f`
- Status: assessment and recommendations for review, not an accepted architecture change
- Scope: step 1 only; no code extraction, interface definition, migration, or deployment

Resolution, 2026-12-08: the user approved the three ownership recommendations. They are ratified in
[Decision 0030](../specs/decisions/0030-separate-statkeeper-and-league-ownership.md); the follow-on
[interface proposal](../specs/statkeeper-interfaces.md) is step 2. The assessment below remains the
historical step-1 record, not the current normative architecture.

## Conclusion

Separate the capture-and-review capability from league operations inside the existing modular
monolith. Keep video, possession, occurrences, statistical events, review, and evidence together;
extracting only the player would miss the product boundary. This is a basketball observation
workspace, not a general-purpose video editor.

The existing [Statkeeper authority](../specs/statkeeper.md#relationship-to-existing-authority)
already calls for a separately named bounded capability inside Courtside and defers a separate
repository/deployment. The pure domain and service layers offer a good starting point. The real
coupling is in database joins, shared identities, authorization, and transaction guarantees.

This document records the current implementation and proposes ownership, rather than replacing
the normative specs. “League” below means Courtside's league-management capability, not a new app
or package name. “Shared” means an explicit responsibility in the existing application, not a new
service or an unrestricted shared-code directory.

## What Exists Today

- The bilingual workbench lives at `src/app/[locale]/statkeeper/`. Its server actions resolve the
  actor, bind Game/session identity, and dispatch the authorized capture services.
- `src/courtside/core/statkeeper-*` holds deterministic profile, ledger, possession, coverage,
  projection, and related rules. The inspected core has no database/framework imports. Small
  dependencies remain on common errors and Game types.
- Statkeeper services use internal transaction/read ports. Concrete SQL and YouTube integration
  are adapters, but the PostgreSQL adapters directly join both Statkeeper and League records.
- Preflight, record/revise/void, possession, progress, review submission, coverage, and provisional
  projection are implemented. Profile activation and role administration have backend services;
  the workbench does not supply a profile editor.
- Verification, publication/recovery, generic published Stat Values, and member evidence navigation
  are specified future delivery, not implemented integration surfaces. Existing member statistics
  still read the points-first Player Stat Lines. Lifecycle columns admitting `verified` or
  `published` do not mean those commands exist.

The delivered boundary is recorded in
[Decision 0029](../specs/decisions/0029-deliver-statkeeper-capture-workbench.md).

## Proposed Ownership Map

| Responsibility | Proposed owner | Boundary to preserve |
| --- | --- | --- |
| League, Season, Team, Player, schedule, Game lifecycle, official score, standings | League | Statkeeper references these identities; it does not create an alternative competition model or change official results. |
| Roster Membership and Game-time eligibility | League | Supplies eligibility at the competition anchor, not today's roster. Statkeeper retains the accepted membership basis. |
| Appeared / DNP declaration | Statkeeper | An observation for this session, distinct from roster eligibility. Corrections must not rewrite roster history. |
| Capture sessions, working revisions, playback progress | Statkeeper | One canonical session per Game; operational resume version stays separate from material ledger version. |
| Occurrences, event credits, attribution, possession, clock annotations, corrections | Statkeeper | Preserve stable identities, immutable revisions, actual command lineage, and initial versus corrected evidence time. |
| Review, coverage, deterministic projection, future verification | Statkeeper | Produces a reviewable basis, not authoritative Game scores or immediate member-stat changes. |
| Profile language, validation, immutable versions, action expansion, projection semantics | Statkeeper | League-owned configuration, not a global fixed event vocabulary. Keep the semantic implementation with its interpreter. |
| Choice/activation of a League's profile | League configuration policy, implemented through the Statkeeper activation service | League Administrator-only; one active version for new sessions; historical sessions retain their pinned version. No second configuration store. |
| Accounts, authentication, role assignments, member admission | Courtside identity/access responsibility | League administrators grant/revoke Statkeeper access. Statkeeper checks current scoped authority; owning a session grants no lasting permission. |
| Stable Game Media identity and association | Courtside Media responsibility | Existing Game Media identity is reused, not copied into a new Statkeeper-only video identity. Capture may register it through a controlled preflight operation. |
| Playback controls, evidence timestamps/windows, capture synchronization | Statkeeper; provider mechanics in a Media/player adapter | YouTube URLs remain generated navigation, not event identity. Playback failure never erases evidence or statistics. |
| Publication workflow and immutable publication evidence | Statkeeper orchestration, with League stat-line acceptance | Future cross-boundary operation, committed in one PostgreSQL transaction; not two independent writes. |
| Authoritative Player Stat Lines, member Game logs/box scores/rankings, legacy manual points | League statistics | Published projections use existing Player/Game identities. Statkeeper-controlled corrections originate in the ledger; historical manual data keeps its supported path. |
| Audit storage, command receipts, database runtime, app shell/localization infrastructure | Shared application infrastructure | Each domain owns its action semantics and attribution. Sharing storage must not split atomic writes or broaden private-data visibility. |
| Future training/inference | Separate future capability consuming approved evidence | Retaining useful provenance is not authorization to export footage, admit datasets, train models, or publish model output. |

## Concrete Coupling and Its Implications

### 1. Preflight is already a cross-boundary transaction

[The preflight store](../src/courtside/adapters/postgres/statkeeper-preflight-store.ts) implements
both profile activation and session-start ports. It locks League/Game records, reads eligible
memberships and the active profile, registers Game Media, and writes the session/ledger/participant
snapshot and receipt. Profile activation also updates the active-profile pointer on `leagues`.

The [preflight migration](../supabase/migrations/20260831120000_statkeeper_capture_session_preflight.sql)
and [ledger migration](../supabase/migrations/20260830120000_statkeeper_event_ledger_foundation.sql)
enforce cross-domain identity and eligibility with foreign keys and triggers. Moving TypeScript
files does not make that persistence independent. Later internal ports must preserve the same
transactional view; independently fetched or cached context cannot silently replace it.

### 2. Read models intentionally compose both capabilities

The [Game queue](../src/courtside/adapters/postgres/statkeeper-game-queue-store.ts) combines completed
Games with session status. The [workbench reader](../src/courtside/adapters/postgres/statkeeper-workbench-store.ts)
combines Game/team/player presentation with the capture basis, and directly reuses the concrete
[review transaction loader](../src/courtside/adapters/postgres/statkeeper-review-store.ts).
Review reads official scores for reconciliation; it does not own those scores.

These are integration read models, not evidence that Statkeeper owns League tables. A later
extraction should make their inputs explicit while retaining consistent snapshots. League UI also
links into the workspace through the admin shell and `players/page.tsx`; those links do not need a
second deployment or authentication flow.

### 3. Role ownership is already outside the capture services

[Role administration](../src/courtside/services/manage-role-assignments.ts) grants/revokes League
Statkeepers alongside other Courtside assignments. Capture adapters query those assignments through
[the authority lookup](../src/courtside/adapters/postgres/statkeeper-authority.ts).
[Member statistics](../src/courtside/adapters/postgres/member-statistics-store.ts) also admits an active
Statkeeper as a trusted League relationship, without granting administrator authority; see
[Decision 0025](../specs/decisions/0025-deliver-statkeeper-authority-and-game-queue.md).

Consequently, moving everything named `statkeeper` wholesale would be the wrong rule: the assignment
records belong to access administration, while capture consumes their authority. Keep current role
checks, revocation, and member admission intact rather than copying grants into session snapshots.

### 4. Not every existing service is safe as an exported entry point

The old [ledger foundation service](../src/courtside/services/record-statkeeper-event.ts) accepts
already-expanded facts and checks provisioned-account identity, not the full current capture-role
policy. [Decision 0022](../specs/decisions/0022-deliver-statkeeper-event-ledger-foundation.md) explicitly
keeps it internal. The [workbench actions](../src/app/[locale]/statkeeper/actions.ts) use the later
authorized occurrence service instead and do not expose the foundation command.

A future module facade must select supported operations deliberately; a blanket export of all
services would weaken the boundary. This is an extraction constraint, not a newly discovered
public endpoint or permission to change behavior in this assessment.

### 5. Publication is the most consequential future connection

The [publication specification](../specs/statkeeper-initial-delivery.md#publication-command) requires
one commit covering the immutable Publication, contribution mappings, Player Stat Lines/values,
session state, audits, and receipt. Publication rechecks current authority, Game/eligibility,
scores, ledger/profile basis, and existing line versions. A committed-but-unacknowledged command is
reconciled through its original receipt; cache or response failure cannot undo it.

Recommend Statkeeper orchestrate that use case and League statistics own the stat-line mutation
rules, using transaction-compatible internal collaborators. Do not call the current
[manual-points service](../src/courtside/services/manage-player-points.ts) as a separately committed
second step: it is administrator-only, points-first, and not a generic publication interface.
Publication has not been implemented, so no extraction can claim this handoff already works.

Likewise, future member evidence reads need a publication-only, allowlisted projection, not the
operator workbench DTO, which contains working occurrences and operator notes. Member admission
and unavailable-video behavior remain governed by the existing delivery spec.

## Ownership Choices to Confirm Before Step 2

1. **Profiles:** keep their semantics/versioning in Statkeeper, with League Administrator-controlled
   activation. This distinguishes League ownership of the configuration from ownership of the code
   that interprets it. Do not duplicate profile definitions in two modules.
2. **Media:** retain Courtside's stable Media identity/association responsibility; let Statkeeper own
   capture timing and evidence bindings, with a reusable provider adapter. The broader domain allows
   Game/Gallery reuse, but current `game_media` implements the narrower one-canonical-Game-video slice.
   No gallery, upload/transcode service, or generalized media migration is implied here.
3. **Publication:** keep one atomic transaction while separating capture orchestration from
   stat-line acceptance. A separate database/service would require a new consistency decision;
   asynchronous synchronization is not equivalent to the current audited promise.

These recommendations fit the existing product authority. They need confirmation as module
ownership choices, not a new decision about which League statistics or user roles to support.

## Preservation Checklist for Any Later Extraction

- Preserve all [CX-01 through CX-14](../specs/statkeeper-capture-experience.md): the single
  video-linked workspace, player-then-action flow, both teams accessible, automatic timestamps,
  basketball-time annotations, compound input, resume, visible acknowledgement, direct correction,
  honest coverage, English/French vocabulary, future published evidence navigation, and provenance.
  The current thin workbench does not yet fulfill every production experience obligation.
- Preserve roster/profile snapshots, current authorization, one canonical session/timeline, and
  unknown versus zero/partial/DNP distinctions. Statkeeping must not gate official Game results.
- Preserve command/occurrence/event identities, canonical bytes and hashes, and the exact projector
  identity `courtside.statkeeper.player-stat-projection/v1`. Moving code alone is not a new projector.
- Preserve material-versus-progress versions, retries, immutable lineage, lock/transaction behavior,
  and required audit attribution. Future correction publication retains the prior published view.
- Keep [Decision 0021](../specs/decisions/0021-defer-statkeeper-review-restructuring.md): record/revise/void
  only; no fabricated attach/split/merge lineage. Preserve deferred training, inference, lineups,
  substitutions/playing-time derivation, spreadsheet workflows, and other deferred capabilities.

Existing preservation evidence includes the Statkeeper unit suites and canonical projection fixture,
the preflight/occurrence/authority PostgreSQL suites, and
[the workbench browser test](../tests/e2e/statkeeper-workbench.spec.ts). Publication/member-evidence
acceptance tests remain future implementation work, not completed checks.

## Handoff

Step 1 produces this ownership map only. After reviewing the three recommendations, step 2 can
define the small internal interfaces for competition context, current authority, profile selection,
Media access, and eventual publication/evidence reads. Their exact types and extraction order are
not settled here. No new public API, repository, package, database, or deployment is needed now.

Per the component guidance, keep this assessment in explanatory documentation. Promote accepted
design changes into `specs/` when decisions are ratified; add executable dependency checks when
the boundaries exist. Do not create empty `contracts/` or `protocols/` folders in advance.
