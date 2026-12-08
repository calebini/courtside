# Deliver a Thin Statkeeper Capture Workbench

- Status: accepted
- Date: 2026-09-06

## Context

The backend supports preflight, occurrence capture and correction, possession, and provisional
review. Operators now need a working browser surface for exercising those contracts with game
video. This is an intentionally plain delivery slice, not the final Statkeeper interaction design.
The Statkeeper authority, initial-delivery specification, capture-experience invariants, and
Decision 0021 remain authoritative; this decision does not weaken their remaining obligations.

## Decision

Deliver `/{locale}/statkeeper` inside the existing Courtside application, in English and French.
League Administrators and assigned League Statkeepers see their authorized completed-game queue.
The server authenticates every request and binds any requested session to the selected Game.
Fresh reads, including workbench refreshes, and new commands require current League capture
authority. After revocation, a service that supports receipt replay may return only the original
acknowledgement to the same authenticated actor. The command identity and canonical content must
match the accepted command, and the Game/session binding still applies. For a start retry, use
the session identified by the accepted start for that Game. Ordinary member access alone does
not grant capture access.

### Preflight and capture

- Require an active League Statkeeping Profile. This slice does not create a global event catalog,
  activate a default profile, or add a profile-authoring screen. Capture actions, roles, labels,
  possession behavior, and preview columns come from the immutable session Profile Version.
- Show the Game, authoritative scores, eligible rosters, and Profile Version before starting.
  Require explicit participation confirmation and DNP exceptions. Browser start commands include
  the confirmed Profile Version and complete eligible membership set; a fresh start rejects
  intervening changes rather than silently using a different preflight basis. Existing internal
  start callers may omit both confirmation fields together; their receipt identities stay stable.
- Embed the canonical YouTube recording using its IFrame API. Playback time is read from the
  ready player when a new occurrence is submitted, independently of the operator-entered Period
  and basketball clock. Play/pause, short seeks, occurrence-linked seeks, and resume are available.
  Unavailable video disables new timestamped capture and does not invalidate saved occurrences.
- Keep both rosters available and make the possessing Team prominent. Player-then-action records
  a single-slot action immediately; compound actions expose their configured participant slots
  before submitting one occurrence. Automatic switch and operator-prompt behavior remain governed
  by the Profile, with explicit manual possession changes and undo of the last possession basis.
- Offer record/revise/void, timestamp and optional evidence-window correction, and operator notes.
  History shows current disposition and revision identity; prior revisions remain immutable in
  storage. A possession dependency conflict stays an explicit rejection requiring possession
  correction, never a silent rewrite of later history. Standalone attach/split/merge stays deferred.

### Acknowledgement and resume

The browser snapshots each submitted command, including timestamp and command identity, once.
It distinguishes pending, accepted, rejected, and uncertain saves. An uncertain save retains the
same request for retry and disables competing writes; retry does not resample the player. A stale
rejection offers a current-state reload. If a write succeeds but its follow-up read fails, the UI
reports the accepted save and requires refresh before more writes. In-page navigation links and
League selection are blocked while a save is pending or uncertain; browser departure warns.
This is not an offline queue: force-closing the page can lose unacknowledged local input.

Implement `save_statkeeper_progress` over the already-defined persistence columns and operational
receipts. It replaces playback offset, Period, clock annotation, and selected Team using a separate
expected progress version. Validation respects Profile durations and session Teams. Accepted
identical retries reuse the receipt; stale versions, changed-command reuse, invalid context, and
unauthorized new writes do not overwrite progress. Progress changes neither the material ledger
version nor audit/coverage/projection hashes. Resume restores the latest acknowledged context.
The browser saves valid context every 15 seconds and offers an explicit save before leaving.

### Review and limits

Expose submission for review, coarse coverage declarations (including a reason for partial
coverage), provisional Player sums, official-versus-recorded Team points, and review warnings.
Unknown remains distinct from zero. The surface does not write authoritative Player Stat Lines.

This slice does not add verification, publication/recovery, member-stat evidence navigation,
profile editing, advanced possession-timeline editing, keyboard optimization, visual design work,
spreadsheet import/export, standalone attach/split/merge, model training, or automatic recognition.
Lineups, substitutions, and derived playing time remain future domain work, not ad hoc UI fields.

## Verification

Focused unit tests cover timestamp parsing and safe player-time conversion. PostgreSQL tests cover
preflight drift, progress acknowledgement/replay, concurrency rejection, authorization, rollback,
resume reads, and preservation of ledger/audit/projection basis. Browser tests exercise bilingual
preflight, DNP exclusion, compound capture, possession effects, lost-acknowledgement retry,
correction conflicts, revision/void, resume, evidence seeking, provisional coverage, video failure,
and denied access. Browser tests substitute the YouTube API at the network boundary; real recording
embedding and playback still require a deployment/browser smoke check.
