# Authenticated Member Player Statistics

- Status: accepted
- Spec version: 0.3.0
- Last updated: 2026-12-12

## Purpose

Courtside gives admitted League members a shared, read-only view of every Player's recorded
statistics. Public schedules, results, and standings remain Team-level surfaces. Individual Player
statistics belong to an authenticated member experience so the League can make performance visible
and enjoyable without publishing Player records to the open web.

The points leaderboard and manual points workflow coexist with published, League-defined
Game statistics. Members can follow a recorded Statkeeper value to the plays behind it.

## Member Audience and Authorization

An Account may read member statistics for a League only after authentication, provisioning, and
server-side confirmation of at least one current trusted League relationship:

- an active League Administrator Assignment for that League;
- an active League Statkeeper Assignment for that League;
- an active Team Captain Assignment for a Season Team in that League; or
- an approved Player Management Relationship to a Player owned by that League.

A `requested` or `revoked` Player Management Relationship does not grant member-statistics access.
A declined request is persisted in the terminal `revoked` state; `declined` is an administrative
outcome, not a separate authorization state. Open registration alone does not make an Account a
League member. A later general League membership concept may extend this audience only through a
separately accepted specification.

Every admitted member may view every Player's member-visible statistics within the same League.
Viewing a Player never grants management authority over that Player. Profile mutation continues to
require an approved Player Management Relationship or League Administrator authority, and manual
points entry remains restricted to League Administrators. Member access alone grants no
Statkeeper capture or publication authority.

All authorization and reads are server-mediated. Browser code receives only the authorized member
projection and receives no database credentials or direct access to authoritative domain tables.

## Points-First Member Experience

The initial member-statistics surface is Season-scoped and provides:

- a scoring leaderboard across the selected Season;
- a searchable or browsable Player directory with Season Team context;
- a Player summary containing confirmed total points and the number of confirmed recorded points
  games; and
- a per-Game points log containing opponent, Game date, Team attribution, final score, known points,
  and verification state; and
- a completed-Game box score showing both participating Teams and their Player points recording
  status.

The newest available Season may be the initial selection, but the UI must not call it active or
current unless Courtside later accepts such a lifecycle concept. Members may select another
available Season when historical data exists. A transferred Player retains the Team attribution of
each Game; a Season summary may span multiple Season Teams and must not rewrite that history.

Member statistics use completed `final` and `forfeit` Games only. Schedule, authoritative result,
and standings views remain Team-level and continue to use authoritative Game scores rather than
Player Stat Line aggregates.

## Completed-Game Box Scores

Every member-visible `final` or `forfeit` Game has a game-centric box score. Its header shows the
Game date, participating Teams, terminal status, and authoritative final score. The authoritative
Game score is the only Team result value; it is never calculated, reconciled, or replaced by
summing Player Stat Lines.

For each participating Season Team, the box score groups every Player whose Roster Membership was
effective at the Game competition eligibility anchor. This row set describes statistic-recording
coverage among eligible Players, not a lineup or appearance record. The UI must not say or imply
that every listed Player participated in the Game.

For manual points, the box score displays availability and value separately from verification.

- no Player Stat Line or unknown points displays as `not recorded`;
- any known points value displays numerically, including known zero as `0`; and
- every known value also displays its independent `provisional` or `confirmed` verification label.

Verification never changes the numeric display, and a numeric value never implies a verification
state. In particular, both provisional zero and confirmed zero display as `0` with their applicable
verification label.

A Player Stat Line remains attributed through the Roster Membership that established Game
eligibility, including after a later transfer. The box score must not substitute a Player's current
Season Team for that historical attribution.

The points-first box score does not display a derived Player-points Team total because partial and
unknown collection could make it appear comparable to the authoritative Game score. A later UI may
show an explicitly labeled recording subtotal or coverage indicator only if it cannot be mistaken
for the Team result.

The member experience provides a path to the same box score from completed Game context and from a
Player Game-log entry. Exact route naming and presentation layout remain delivery choices.

## Unknown, Zero, and Aggregation

Unknown points and known zero remain distinct at every read boundary:

- a missing Player Stat Line or a line with unknown points displays as not recorded and contributes
  neither points nor a denominator observation;
- a confirmed line with known `0` contributes zero points and one recorded points game; and
- roster eligibility alone never proves that a Player appeared in a Game.

The UI therefore uses `recorded points games`, not `games played`, until Courtside owns an explicit
appearance statistic. Confirmed total points are the sum of confirmed known points. Points per
recorded points game are confirmed total points divided by confirmed recorded points games. Both
values must expose their recorded points game coverage so partial collection is not presented as
complete Season participation.

The initial scoring leaderboard ranks Players by confirmed total points descending. Players with
equal totals share the same rank; a stable presentation order does not break the statistical tie.
A Player appears after at least one confirmed known points value, including a confirmed zero.

A known provisional value may appear in the Player Game log or completed-Game box score with a
clear `provisional` label. It is excluded from confirmed totals, averages, and leaderboard rank. A
UI may show a separate pending subtotal, but it must not combine provisional and confirmed values
into an apparently authoritative total.

### Statkeeper publication

[Decision 0034](decisions/0034-publish-statkeeper-revisions.md) extends the points source.
Use the current publication's pinned `player_points` statistic on each configured surface.
Display confirmed partial subtotals with a partial label, including zero. Exclude these subtotals
from totals, averages, denominators and rank. Manual lines retain the known-points rules above.

## Published Game Statistics and Video

[Decision 0035](decisions/0035-deliver-member-statkeeper-evidence.md) extends the same Game log
and box score with Statkeeper values. Use the labels and display order from the Profile Version
pinned at publication. Show only statistics enabled for that surface. A known zero is selectable,
a partial subtotal carries a partial label, and an unknown value remains unrecorded.

A member selecting a published number can inspect its contributing plays, seek the embedded
recording, or open a timestamped YouTube link. Apply [SI-07](statkeeper-interfaces.md#si-07--published-evidence-projection)
on every selection, including direct links. Empty contribution sets preserve the value and coverage
state. Manual points have no video evidence. Unavailable playback preserves the published play
details. Never substitute unpublished corrections or another publication for the selected evidence.

Each additional statistic uses the existing Player Stat Line identity and remains nullable.
Only expose statistics with accepted collection, validation and aggregation rules. Detailed
Season leaderboards, appearance counts, minimum sample sizes and derived rates require their own
rules. Each aggregate must state its known-value coverage independently of points.

## Privacy and Disclosure

The member projection may disclose Player display name, Season Team attribution, completed Game
context, known Player statistics, coverage, verification and the published play details
allowed by SI-07. Exclude User Account identity, email address, Player Management Relationships,
administrative reasons, Audit Records, Command Receipts and prior corrected values.

This specification does not make Player profiles, profile photos, rosters, Player Stat Lines, or
game logs public. Profile-photo visibility remains governed by
[`player-management.md`](player-management.md). The unauthenticated portal remains governed by
[`public-portal.md`](public-portal.md).

## Delivery Boundary

The first delivery is a localized, protected, read-only member destination with a points
leaderboard, Player discovery, Player Game logs, and completed-Game box scores. English and French
labels are required, and Game dates render in the League timezone. The read model may aggregate
authoritative records for delivery but does not become an editable source of truth.

Member home-page organization, notifications, comparisons, badges, charts, exports, fantasy-style
features, public Player pages, and member statistic corrections remain
deferred. Future member features must reuse this admission and read-authorization boundary unless a
later accepted specification changes it.
