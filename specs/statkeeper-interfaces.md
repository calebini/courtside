# Statkeeper / Courtside Internal Interfaces

- Status: proposed
- Spec version: 0.1.0
- Last updated: 2026-12-08
- Scope: step-2 design; no runtime extraction or new deployment

## Authority and Delivery Status

[Decision 0030](decisions/0030-separate-statkeeper-and-league-ownership.md) accepts the ownership
split. This document proposes the internal interfaces that express it. The
[product authority](statkeeper.md), [capture experience](statkeeper-capture-experience.md), and
[initial-delivery contract](statkeeper-initial-delivery.md) retain authority over behavior. No
interface here relaxes those contracts or promotes a deferred capability.

Names below describe target internal ports and value objects, not HTTP endpoints, currently exported
TypeScript symbols, or a separately versioned public SDK. Required data and operation semantics are
specified here; existing command/result definitions are reused by reference rather than forked.
Statkeeper operates inside Courtside. A delivery slice introduces an interface operation when its
workflow needs to cross an ownership boundary. Each operation ships with its first caller and
the checks for the behavior that caller uses.

There are two distinct delivery classes:

- **Existing workflow:** these services and adapters already support capture. A slice can adopt
  individual operations as it changes the corresponding workflow.
- **Future delivery:** publication and member evidence contracts already required by the delivery
  spec. Their respective delivery slices introduce the operations below.

| ID | Interface | Provider → consumer | Class |
| --- | --- | --- | --- |
| SI-01 | Trusted identity and current access | Courtside identity/access → Statkeeper and member delivery | Existing workflow |
| SI-02 | Competition context | League → Statkeeper | Existing workflow |
| SI-03 | Profile versions and active selection | Statkeeper profile semantics + League selection → capture and member presentation | Existing workflow; generic member consumption later |
| SI-04 | Game Media and playback | Courtside Media/provider adapter → Statkeeper; published evidence later | Existing workflow; member evidence later |
| SI-05 | Authorized Statkeeper facade | Statkeeper → application delivery | Existing workflow |
| SI-06 | Transactional publication acceptance | League statistics → Statkeeper orchestration | Future delivery |
| SI-07 | Published evidence projection | League stat-line reads and Statkeeper publication reads → Courtside member statistics | Future delivery |

## Common Contract Rules

### Identity, values, and privacy

Use the existing UUID identities for League, Season, Game, Season Team, Player, Roster Membership,
Profile Version, Media, session, working revision, occurrence, event, and command. No translation
table or new identity namespace is introduced. Existing identity validation/canonicalization applies.

Canonical media offsets and clock values are safe-integer milliseconds. Use the existing Period,
clock annotation, profile, coverage, and possession types; do not reduce unavailable clocks to null
or partial/unknown values to zero. Display names, locale, generated URLs, and transport envelopes
never replace identifiers or become new hash inputs. Preserve the existing canonical serialization,
ordering, and `courtside.statkeeper.player-stat-projection/v1` identity.

`TrustedActor` means the provisioned Account identity obtained by server-side session verification.
It is supplied by application composition, not deserialized from a browser. A TypeScript brand or
an actor ID alone does not establish authentication or permission. No interface exposes credentials,
SQL clients, raw provider errors, or an unrestricted Account directory to browser code.

### Transaction-scoped collaborators

The composition adapter opens one checked-out PostgreSQL connection for an authoritative command
and constructs the required ports against that connection. Each port's reads and writes participate
in that transaction; collaborators cannot begin/commit independent transactions, retain the scope
after callback completion, or fetch material context through another pool connection. Services
receive domain operations, not `PoolClient`, SQL strings, or network APIs.

Read-only queue, workbench, preview, and future published-evidence assembly use a consistent snapshot
of all participating records. A preview is not a reservation and a read DTO is not a write credential.
Writes re-read the required basis under their existing locks. Do not fetch a roster/profile on one
request and treat it as authoritative on a later write merely because it came from an internal port.

Preserve current command-specific lock ordering. Session start serializes command handling, locks
the Game, and coordinates League profile selection in the same transaction. Profile activation
serializes by League. Material capture uses session/head locks; progress retains its separate
version and does not advance the ledger. Future publication follows the delivery contract's
command → session → Game → affected stat-line lock sequence, with deterministic line ordering.

### Receipts and outcomes

The service owns validation, canonical command hashing, command serialization, and receipt replay.
Moving an operation behind a facade must not rename its persisted command type, hash a new wrapper,
or change its accepted payload/result identity. Earlier internal session-start callers may omit
both preflight confirmations together and retain their existing command hashes and receipts.

An identical accepted retry acknowledges the original operation; changed content under that identity
rejects. Rejected commands have no material write/receipt. Preserve existing safe service-level
receipt replay rules, including acknowledgement after role revocation where supported; replay never
grants a new read or mutation. Do not introduce a general receipt-lookup endpoint or allow a command
ID alone to retrieve another actor's data. New reads and writes require current authorization.

Distinguish definite domain rejection from unknown transport/commit outcome. Once accepted, failure
to refresh a read model cannot turn the command into a rejection. The workbench keeps the same
command identity and captured timestamp for uncertain retries. Future publication also preserves
the stronger recovery procedure in the delivery spec: canonical session/receipt reconciliation,
original-command retry, and independently idempotent cache invalidation by Publication identity.

## SI-01 — Trusted Identity and Current Access

**Owner:** Courtside identity/access. **Consumer:** authorized application services.

The server session adapter resolves `TrustedActor { accountId }` or no authenticated account.
Transaction-bound access operations are:

| Operation | Input | Result / guarantee |
| --- | --- | --- |
| `captureAuthority` | League ID; scope-bound trusted actor | Current `isLeagueAdministrator` and `isLeagueStatkeeper` facts; capture requires either. No assignment/contact details. |
| `requireProfileAdministrator` | League ID; scope-bound trusted actor | Success only for a current League Administrator; otherwise safe denial. |
| `requireMemberStatisticsAccess` | League ID; scope-bound trusted actor | Current admitted League relationship under member-statistics policy, including active Statkeeper assignment; not capture authority. |

The facade may resolve a target's owning League internally. Fresh reads, new mutations, and
workbench refreshes require current authority for that League and operation. After capture
authority is revoked, the original authenticated actor can still receive the original
acknowledgement of an accepted command under SI-05's receipt replay rules. Wrong-League and denied/missing targets must not
leak another League's records. Permission booleans displayed in a queue are advisory, not reusable
grants. A session's creator is not a permanent permission holder.

Role grants/revocations remain in `manage-role-assignments.ts`, not the Statkeeper facade. Statkeeper
does not receive an Account search port. The existing member-statistics admission semantics remain;
this design does not add capture-only/reviewer-only roles or a new member-access policy.

## SI-02 — Competition Context

**Owner:** League. **Consumer:** Statkeeper preflight, queue, review, and future publication.

Within an authorized read or write scope, expose:

- `listCompletedGames(leagueId)` → summaries of Games in that League that meet the same eligibility
  rule as `readCompletedGame`: status `final` or `forfeit` and a competition eligibility anchor.
  The summaries omit session state. Statkeeper joins its own session summaries and applies existing
  queue grouping/order.
- `readCompletedGame(gameId)` → `CaptureGameContext` or absent. Only anchored `final`/`forfeit` Games
  qualify; unavailable/not-eligible targets cannot start capture.
- `lockCompletedGame(gameId)` → the same context under the required Game write lock, revalidated
  at command execution; used by preflight and future publication.

`CaptureGameContext` contains Game/League/Season IDs, phase, terminal status, competition eligibility
anchor, home/away Season Team IDs, and authoritative home/away scores. Presentation data includes
League name/timezone, Season name, Team names, and queue scheduling/completion times as required by
the existing queue. Those presentation values are not new ledger/hash fields.

`eligibleRoster(gameContext)` returns the complete eligible set at that context's anchor:
`{rosterMembershipId, playerId, seasonId, seasonTeamId, displayName}` per membership. This operation
runs in the same scope as its Game read. League owns eligibility rules; Statkeeper owns the separate
appeared/DNP declaration and rejects invalid or ambiguous assignments under its existing rules.

When a new start supplies preflight confirmations, require both the complete eligible membership
set and the Profile Version. Compare both with the locked transaction-time basis and reject any
mismatch. SI-05 requires both fields for every browser start. Existing internal callers may omit
both together and start from the locked transaction-time basis. An identical accepted retry
replays the original receipt.

Existing sessions read their saved attribution basis, not the current active roster. Publication rechecks
eligibility and the unchanged Game anchor/Teams against that basis; conflicts reject, never remap
identities automatically. Review reads current official scores for reconciliation without writing
them or freezing them at session start.

No Statkeeper port is allowed to create/rename Players, edit memberships, finalize/correct a Game,
or change standings. Statistical completeness never gates those League operations.

## SI-03 — Profile Versions and Active Selection

**Owners:** Statkeeper owns profile semantics/version records; League owns activation policy and
its active-version selection. There is one store of each, not copied definitions.

Statkeeper's internal profile reader provides
`readVersion(leagueId, profileVersionId)` → an immutable `ProfileVersion` or absent, with
`{id, leagueId, versionNumber, contentHash, definition}`. It validates stored canonical content
against its hash and rejects corruption or cross-League identity. The definition is exactly the
existing `StatkeeperProfileDefinition`, including English/French labels, coverage groups, event
outcomes/contributions, participant slots, action emissions, and period configuration.

League's transaction-bound selection port provides:

- `readActiveVersionId(leagueId)` → Profile Version ID or null;
- `lockProfileSelection(leagueId)` → current selection while serialized for activation/start;
- `replaceActiveVersionId(leagueId, expectedVersionId, newVersionId)` → success or conflict, only
  within the authorized profile-activation transaction and for a version owned by that League.

`activate_statkeeper_profile` remains the only composed activation use case: trusted actor, command
ID, League ID, expected active version (nullable), and complete replacement definition. It enforces
administrator permission, lineage compatibility, canonical validation, no-op/stale rejection,
immutable next-version creation, pointer replacement, audit, and receipt in one transaction.
The result remains `ActivateStatkeeperProfileResult`; do not expose the pointer writer to delivery.

New sessions require an active version. Resume loads the session's pinned version even if the
League's active pointer changes or is unset. Member presentation will use the published version,
not the newest vocabulary. This interface adds no arbitrary executable rules, global event catalog,
profile editor, or new statistic calculation primitives.

## SI-04 — Game Media and Playback

**Owner:** Courtside Media identity/association, with provider-specific adapters. **Consumer:**
Statkeeper preflight and workspace, later member evidence delivery.

The pure YouTube reference normalizer retains the existing accepted inputs and returns canonical
provider asset identity plus original reference. It makes no network request and does not certify
availability or video rights. Moving this helper must not alter receipt normalization/hashes.

Transaction-bound Media operations are:

- `readGameMedia(leagueId, gameId)` → `GameMediaRef` or absent;
- `ensureCaptureGameMedia(lockedGameContext, normalizedReference)` → matching existing identity or
  newly registered identity in the enclosing session-start transaction, or a conflict.

`GameMediaRef` contains `{mediaId, leagueId, gameId, provider, providerAssetId}`. The original submitted
reference and attribution are retained internally under current rules, not included in member DTOs.
Enforce current Game/provider-asset uniqueness and League ownership. A conflicting association or
different timeline cannot be overwritten by ensure/retry. Registration, session snapshot, and start
receipt roll back together. No standalone general media-administration command is introduced.

The browser-facing player boundary supplies ready/unavailable state and the existing controller
operations `currentTimeMs()`, `seek(ms)`, `play()`, `pause()`, and `destroy()`. Only submission of
a new occurrence requires a ready player: the workspace samples `currentTimeMs()` once and stores
the timestamp with the submitted command. A retry sends that same command and timestamp without
consulting the player, even if playback has since become unavailable. SI-05's authorization,
receipt, and Game/session binding rules apply. The server validates media/time
binding, not the physical truth of the browser click. Game-clock annotation stays independent.

Evidence navigation consumes a structured Media reference plus evidence offset; adapters derive
embed/provider links without altering canonical time. Failed playback reports unavailable, not a
fake timestamp. Saved records remain intact. Later member
reads report unavailable evidence without discarding published statistics. This defines neither
media replacement/remapping nor multi-camera synchronization, uploads, downloads, or clip extraction.

## SI-05 — Authorized Statkeeper Facade

**Owner:** Statkeeper application layer. **Consumer:** existing Next.js delivery/composition.

Proposed operations on a server-composed facade, with a bound trusted actor:

| Operation | Input | Output |
| --- | --- | --- |
| `listLeagues` | none | Only Leagues currently admitting this actor to capture; ID/name only. |
| `readQueue` | League ID | Existing `StatkeeperGameQueueResult`, composed from League context and Statkeeper sessions. |
| `readWorkbench` | Game ID | Existing operator-only `StatkeeperWorkbench` shape, or safe denial/absence; one consistent snapshot. |
| `previewProjection` | selected Game ID and session ID | Within the authorized read snapshot, require the session to belong to the selected Game before returning the existing projection preview. Deny a mismatch even when the actor can access both Games. |
| `executeCaptureCommand` | selected Game ID and actor-free command input | Existing operation-specific accepted result or safe rejection/uncertain outcome; optional refreshed workbench is separately authorized. |
| `activateProfile` | actor-free activation command | Existing `ActivateStatkeeperProfileResult`; administrator-only, not an ordinary capture permission. |

The initial `executeCaptureCommand` allowlist is exactly the implemented workflow:
`start_statkeeper_session`, `record_statkeeper_occurrence`, `revise_statkeeper_occurrence`,
`void_statkeeper_occurrence`, `set_statkeeper_possession`, `save_statkeeper_progress`,
`replace_statkeeper_participation`, `submit_statkeeper_for_review`, `replace_statkeeper_coverage`,
and `verify_statkeeper_revision`.

Reuse command/result types from the corresponding services, removing actor identity from delivery
inputs and injecting it server-side. Retain the current Game-to-session binding check. Commands
that change an existing material ledger require its expected version. Only
`revise_statkeeper_occurrence` and `void_statkeeper_occurrence` also require the expected occurrence revision.
Session start creates ledger version one and takes no expected ledger version. Progress uses its
own expected progress version. No new command discriminator or alternate write
path is implied by the facade method name. Existing workbench response adaptation continues to
support accepted-without-refresh, rejected, and retryable states.

For a service that supports receipt replay after revocation, `executeCaptureCommand` returns the
original acknowledgement when the authenticated actor, command identity and canonical content
match the accepted command and its target is bound to the selected Game. For session commands,
verify the session belongs to that Game. For a start retry, use the session identified by the
accepted start for that Game. After revocation the response contains only the service's receipt
acknowledgement, including the original session and receipt identities for a start. Any request
to refresh the workbench requires current capture authority.

For a fresh browser `start_statkeeper_session`, require both the operator-confirmed Profile
Version ID and the complete confirmed set of eligible Roster Membership IDs. SI-02 compares both
against the locked transaction-time basis before creating the session. A missing field or mismatch
rejects the new start. An identical accepted retry follows receipt replay even if that basis has
since changed.

The facade composes SI-01–SI-04 with Statkeeper's own stores. Delivery stops importing concrete
transaction loaders or assembling domain rules; composition may instantiate adapters. The current
concrete review-loader reuse is an extraction target, not a public interface to export. The
foundation `record_statkeeper_ledger_occurrence` operation remains internal and absent from the
allowlist because it is not the authorized action-expansion boundary.

The operator DTO may include operator notes and working occurrences, but not private competing-actor
identity. Never use it for member evidence. Publication,
post-publication working-revision commands, and abandonment are not added to the runtime facade
until their own delivery slices implement and test the authoritative contracts.

## SI-06 — Transactional Publication Acceptance (Future Delivery)

**Orchestrator:** Statkeeper. **Acceptance owner:** League statistics. **Scope:** one write transaction.

The future `publish_statkeeper_revision` input remains the delivery-spec command: command/session
IDs, expected ledger version, expected verified ledger-basis and projection hashes, discrepancy
acceptance and optional reason, plus server-resolved actor. It is not a request to submit arbitrary
player totals or a browser-generated publication package.

After authorization, locking, verification-state checks, and recomputation, Statkeeper constructs a
transaction-local `VerifiedPublicationBasis`. Its data comprises session/Game/League/working-revision
IDs; pinned profile ID/hash and projector identity; ledger version/hash and projection hash;
current eligible/participation basis; complete projected Player values and contribution identities;
effective coverage; official-score reconciliation, warnings, and validated discrepancy acceptance.
It also carries the intended Player Stat Line targets of the verified projection. During verification,
League statistics reads the current line identity and version for each eligible Player in the Game,
or explicit absence if there is no line. Statkeeper saves those expectations with the accepted
verification of that working revision. They are server-side concurrency metadata, outside the
canonical ledger/projection hashes and publication command payload. A later verification records
its own expectations.

Publication loads the saved expectations for the verification being published. Before any mutation,
League acceptance compares them with the current locked targets, including expected absence on
create. An intervening insert, deletion, replacement, or version change rejects the entire
publication as stale. Preserve the Game lock, per-line version checks and Player/Game uniqueness
through commit so a concurrent create cannot overwrite or duplicate a line.

The League statistics collaborator exposes:

1. `lockPublicationTargets(gameContext)` → all existing Game stat lines, including DNP candidates,
   with Player/membership/Team identity, current line version, manual or Statkeeper source basis,
   existing values, verification/completeness, and current Publication association when present.
2. `applyVerifiedProjection(basis, lockedTargets, publicationIdentity)` → resulting line/value
   identities and versions plus audit identities, without committing or issuing its own receipt.

Statkeeper supplies the immutable Publication identity/snapshot and contribution mapping; League
acceptance validates attribution, line versions, source compatibility, value/coverage rules, and DNP
conflicts. It reuses existing Player/Game line identities, creates missing appeared lines, and
appends required stat-line audits. Mapping and resulting value identities are persisted together.
The locked targets supply the current state for comparison with the saved expectations.

The current points-first schema/service is not an implementation of this collaborator. The generic
values/source-provenance migration and tests are prerequisites. Preserve the specified first-
publication conversion: known manual values on DNP lines conflict; retained unknown DNP history
does not become appearance; converted lines clear legacy points in favor of the semantic-role
value. Direct manual-points writes are rejected for a Statkeeper-controlled Game only once the
publication ownership boundary exists, not simply because a capture session has started.

When the recomputed scoring comparison has a mismatch, Statkeeper records the required explicit
acceptance and nonblank reason in a discrepancy-acceptance Audit Record in the same transaction,
even if no Player Stat Line materially changed. With matching scores, the orchestrator ignores
discrepancy acceptance and emits no discrepancy audit or reason. Statkeeper then completes session
publication state and the command receipt before commit. All partial failures before commit roll back the entire operation. Existing published values
stay visible while a correction is reviewed; replacement becomes visible atomically. Corrections
to Statkeeper-controlled values originate in the ledger, not the League manual-points UI.

After commit, publication-scoped cache invalidation is independently retryable. Recovery replays
the original receipt and cannot create another Publication, audit, value change, or mapping. A
separate queue, remote call, or two-transaction workflow would require a new accepted consistency
decision; it is not an interchangeable implementation of this interface.

## SI-07 — Published Evidence Projection (Future Delivery)

League member statistics composes two reads in one consistent snapshot, under current SI-01
admission. League statistics supplies the authoritative current line, value and Publication
association, including manual values. Statkeeper supplies the immutable contributions for the
associated Publication.

`readPublishedValueEvidence(gameId, playerStatLineId, statKey, expectedPublicationId)` runs in the
context of the requesting member Game log or box score, bound by server-side delivery. Validate
the Game/Player/League binding and apply that surface's value projection. For Statkeeper values,
use the Profile Version pinned by the current Publication: the Game log requires
`showOnMemberGameLog` and the box score requires `showOnBoxScore`. A hidden or unknown key returns
the same inaccessible result as a missing target, including on direct requests. Only after these
checks may the read return a value or its evidence.

On initial selection, a null `expectedPublicationId` skips only the expected-ID comparison.
For a non-null ID, compare it with the current Publication association in the same snapshot.
A mismatch returns safe refresh guidance. A match, or an initial selection with a null ID,
continues with the visible value. For a visible manual value, return its
ordinary member presentation without contributions. For a visible Statkeeper value, read the
contribution set for the selected value and Publication within the same snapshot.

For Statkeeper values the result contains Publication, stat-line, Player, Game, Profile Version,
and statistic identities; recorded value and coverage/verification labels; published localized
statistic labels; and contributing event/occurrence/revision IDs with increments, published Media
identity, evidence timestamp/window, and clock/Period annotations. Provider navigation is derived
separately by SI-04. Never resolve a published contribution through an occurrence's latest working
revision, which may contain an unpublished correction.

Distinguish:

- a published value with contributors and available or unavailable video targets;
- an empty contribution set, accompanied by the actual value/coverage state (not proof of zero
  or completeness by itself);
- a manual/historical value without Statkeeper provenance, which has no fabricated evidence;
- an inaccessible/missing target or stale publication, with no private-data disclosure.

Complete known zero has an empty contribution set. Partial subtotals remain labeled partial and
excluded from complete aggregates/rank under the delivery contract. Unavailable video retains the
published evidence identities/metadata and reports `evidence_unavailable`; recovery of the provider
does not require republication, but changing evidence content does.

Exclude operator notes, actor/contact data, audit/correction reasons, confidence/model provenance,
working revisions/unpublished occurrences, and DNP details beyond ordinary appearance presentation.
The opaque occurrence-revision ID identifies the published contribution; it does not grant access
to internal revision history. Membership controls Courtside's display, not a copied YouTube URL.

## Adoption Checks and Scope Gates

These are acceptance requirements for later implementation, not claims that new interface tests
already exist. Existing Statkeeper tests remain preservation evidence.

| Boundary | Required evidence when implemented |
| --- | --- |
| SI-01 / SI-05 access | Deny capture requests with a forged actor, a mismatched League or session, or ordinary member access alone. The raw ledger command stays internal. |
| SI-01 / SI-05 revocation | After the actor loses capture authority, deny new capture reads and writes. Where the service supports receipt acknowledgement after revocation, an identical retry by the original actor acknowledges the original receipt. Any workbench refresh requires current capture authority. |
| SI-02 / SI-03 fresh start | For an eligible Game without a session, an authorized browser start creates the canonical session and its receipt when both the confirmed roster membership set and Profile Version match the locked basis and all other preflight requirements pass. A fresh browser start with either confirmation missing or stale is rejected. Existing internal callers can start with both omitted using the locked roster and Profile Version. |
| SI-02 / SI-03 retry | Accept a browser start, activate a different Profile Version, then retry the identical accepted command. The retry returns the original session and receipt identities. |
| SI-02 / SI-03 roster and profile | DNP and eligibility stay distinct, resume uses the pinned Profile Version, and profile activation, its audit and its receipt roll back together. |
| SI-02 / review | A later official-score correction changes reconciliation on a fresh preview, not historical attribution or official results via Statkeeper. |
| SI-04 | Matching Media identity reused, conflicting timeline rejected; registration/start rollback together; automatic timestamp survives lost-ack retry; unavailable player does not invent time. |
| SI-05 | English/French action identities, compound capture, reversible possession, corrections, resume, stale handling, and accepted-with-failed-refresh behavior preserved. |
| Transaction composition | All participating ports use the same connection/scope; no nested independent commits; failed writes preserve complete state; repeatable-read composition stays consistent. |
| SI-06, later | Manual conversion/DNP conflict, no direct post-publication manual edit, stale verified basis, a line edited or created between verification and publication, full rollback, immutable replacement, and post-commit recovery exercised. |
| SI-07, later | A key visible only on the Game log yields evidence there and an inaccessible result on the box score, and vice versa. Hidden keys yield neither value nor evidence. Working corrections preserve the published revision, zero/partial/manual cases stay distinct, stale publications prompt refresh, and unavailable video and private fields follow the member-read rules. |
| Identity preservation | Canonical fixture bytes/hashes and projector identity unchanged by extraction; receipt replay does not depend on file location or new facade naming. |

Select operations by the workflow a slice delivers. For example, a preflight change that needs
Game and eligible-roster data can introduce those SI-02 reads while using the existing capture
services. Ship SI-06 acceptance with publication and SI-07 with member evidence navigation.
No product slice depends on extracting all seven interfaces.

Keep the single workspace and all CX-01–CX-14 obligations, including those not yet delivered.
Standalone attach/split/merge stays deferred under Decision 0021. No spreadsheet ingestion,
lineups/substitutions/playing-time engine, model training/inference, offline synchronization,
separate deployment, or public integration API is added. No data migration is required merely to
name these internal responsibilities.
