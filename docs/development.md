# Courtside Development

## Prerequisites

- Node.js `24.18.0`, matching `.nvmrc`
- npm, using the committed lockfile
- Docker Desktop or another Docker-compatible runtime for local Supabase and PostgreSQL integration tests

## Install and Verify

```sh
npm ci
cp .env.example .env.local
npm run verify
```

The committed example contains project-local connection details, Supabase's public browser key, a
placeholder for the local server-only service-role key, the local site URL, and open local
registration mode. After starting Supabase, copy the `SERVICE_ROLE_KEY` reported by
`npx supabase status -o env` into `SUPABASE_SERVICE_ROLE_KEY` in `.env.local`. Deployed environments
must supply their own database connection, public project key, private service-role key, canonical
site URL, and explicit registration mode. Server credentials must never use a `NEXT_PUBLIC_`
variable.

`npm run verify` checks repository invariants, lint, TypeScript, unit tests, and the production Next.js build. Integration tests are separate because they require PostgreSQL.

## Local PostgreSQL

The project-scoped Supabase CLI is installed as a development dependency. Start the local stack and replay all migrations:

```sh
npm run db:start
npm run db:reset
```

The authenticated slices enable the local API gateway, Supabase Auth, private profile-photo Storage, and Inbucket email testing. The first startup downloads the required images and can take several minutes without much terminal output.

Run the transactional integration suite against the local database:

```sh
TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres npm run test:integration
```

Run the authenticated browser slice against a freshly reset local stack:

```sh
npx playwright install chromium
npm run db:reset
npm run test:e2e
```

The browser tests exercise the complete Game lifecycle plus Player creation, display-name replacement, roster addition, transfer, ending, audit history, and English/French delivery. Reset the local database afterward when you want the original demo state again.

Stop the local stack when finished:

```sh
npm run db:stop
```

Never use a production connection string for integration tests. The suite truncates its database between cases.

## Application

Start the Next.js development server:

```sh
npm run dev
```

The localized public portal is available at `/en` and `/fr`, with schedule, results, and standings at `/{locale}/schedule`, `/{locale}/results`, and `/{locale}/standings`. These routes require no login and render fresh authoritative data in the League timezone.

The authenticated slices add localized registration, sign-in, password recovery, the protected `/{locale}/players` profile portal, the League-wide `/{locale}/stats` member destination, and a shared administrator shell. `/{locale}/admin` is the recurring-work overview, `/{locale}/admin/games` owns complete Game operations, `/{locale}/admin/setup` contains infrequent League and Season setup, and the People workflows remain at `/{locale}/admin/rosters` and `/{locale}/admin/player-access`. Registration confirmation and password-recovery messages are visible in local Inbucket at `http://127.0.0.1:54324`. Resetting the local database loads disposable fixtures:

```text
Email: admin@courtside.local
Password: courtside-local-admin
```

Member credentials are `member@courtside.local` / `courtside-local-member`. These credentials exist only in the project-local Supabase seed and must never be reused in a deployed environment. Local self-sign-up is open and requires confirmation through Inbucket; production needs an explicit registration mode, transactional email, and abuse controls.

## Statkeeper Workbench

The intentionally plain capture screen is at `/en/statkeeper` and `/fr/statkeeper`, linked from
the administrator shell and eligible accounts' profile pages. Sign in as a League Administrator
or an assigned League Statkeeper, select a completed Game, enter its YouTube URL, and confirm
participation/DNP. The League must already have an active Statkeeping Profile, configured through
the existing profile-activation service; this slice has no profile editor or automatic default.
The normal seed does not activate one. The focused browser test provisions its own test profile.

Set possession and the visible basketball clock, select a Player, then an action. Compound actions
ask for their remaining participants. The player supplies video time automatically; the basketball
clock is separate and must be updated by the operator. History entries seek the video and expose
revision/void controls. Possession dependency conflicts may require an explicit possession undo
before a correction can be accepted. Review coverage and select **Verify revision** to freeze the
reviewed basis. **Publish revision** publishes member statistics and closes manual entry for that Game.
When the scores differ, accept the discrepancy and explain the gap to publish partial subtotals.
If confirmation is lost, use **Check publication** in the same tab, even after reloading. The
original command is reconciled before any write.

On a published Game, choose **Begin correction**. The draft starts with the published plays,
participation, possession and coverage. Give a reason when voiding a published play. Review the
coverage again, then select **Save coverage**, **Verify revision** and **Publish correction**.
Use **Check publication** if the response is lost. **Discard correction** returns to the last
publication, even after verification. Members see the previous values and plays until the
correction is published. Refresh an older evidence selection to see the current statistics.

Open `/en/stats` or `/fr/stats` as a member. Select a published number in a Game log or box
score, then select a play to seek the recording or open it on YouTube. The profile saved with the
Game controls which statistics appear in each view. Manual points have no video links.

Resume context saves every 15 seconds when valid. Use **Save resume position**
before leaving. If a save outcome is uncertain, use **Retry same request** before navigating away.
This is not offline capture; forcibly closing a page can lose unacknowledged input.

Run the focused browser flow against a freshly reset disposable stack:

```sh
npm run db:reset
TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres npx playwright test tests/e2e/statkeeper-workbench.spec.ts
```

The browser test substitutes the [official YouTube IFrame API](https://developers.google.com/youtube/iframe_api_reference)
at the network boundary for deterministic timing and failure tests. Before deploying this surface,
also smoke-test an actual embeddable recording in the target browser/origin: load, seek, sample a
capture timestamp, resume, and follow a published value back to the play in the member view.
A blocked embed must preserve the published details and offer a retry.
Video capture, corrections, and review use the real application and local PostgreSQL in the tests.

## Implemented Slices

The first slice is implemented by:

- `src/courtside/core` for configuration identity, Game finalization rules, and standings;
- `src/courtside/services/finalize-game.ts` for authorization, freeze, audit, idempotency, and orchestration;
- `src/courtside/adapters/postgres` for the concrete transaction;
- `supabase/migrations/20260807190000_initial_game_result_slice.sql` for persistence invariants; and
- `tests/unit` and `tests/integration` for executable expectations.

The second slice supplies verified login delivery and a protected League Administrator interface. The third slice adds reusable Venue reads plus scheduling, rescheduling, postponement, cancellation, and Game start. League-local wall-clock input is resolved through the Temporal adapter and rejects ambiguous or nonexistent daylight-saving times.

The fourth slice unifies finalization, explicit-score forfeiture, and terminal-status-preserving result correction in one authoritative transaction. It records the competition eligibility anchor, requires a reason for correction, preserves prior values in append-only audit history, and recomputes standings immediately.

The fifth slice adds the unauthenticated bilingual public portal. A dedicated PostgreSQL read adapter exposes only allowlisted League competition data and reuses the standings engine; User Accounts, audit actors, correction reasons, and administrative configuration remain private.

The sixth slice adds durable Players and non-overlapping, half-open Roster Membership intervals. League Administrators can create and rename Players, add and end memberships, and atomically transfer a Player within a Season while PostgreSQL and append-only audit preserve history.

The seventh slice adds Player Management Relationships, account-requested access with administrator batch review, private Player profile updates, and validated private photo Storage. The eighth slice adds open-or-closed registration configuration, confirmed-email Account provisioning, saved language preference, and non-enumerating password recovery. The ninth slice adds the controlled, planned-by-default staging bootstrap for the first League and League Administrator assignment; its operator procedure is in `docs/operations.md`. The tenth slice adds authenticated, audited Season creation with normative standings defaults and an explicit empty playoff configuration. The eleventh slice adds batch durable-Team reconciliation, Season participation, and dependency-safe participation removal. The twelfth slice adds audited reusable Venue creation, correction, and archival while preserving existing Game references and excluding archived Venues from future scheduling. The thirteenth slice adds audited pre-freeze editing of standings point values and ranking order, preserves every unedited Season rule, and changes to a read-only summary once the first authoritative result freezes configuration. The fourteenth slice reorganizes administration around recurring work with a shared shell, a bounded state-driven League Desk, a complete Games workspace, and a separate League Setup destination without changing domain services or persistence. The fifteenth slice adds ordinary post-bootstrap League Administrator grants and revocations plus Season-Team Captain assignment, reassignment, and revocation with final-administrator protection and audit.

The sixteenth slice adds exact-name-confirmed deletion of a dependency-free Season while retaining
audit history and protecting used Seasons from destructive removal.
The seventeenth slice adds points-first Player Stat Lines attributed through Game-time roster
eligibility, with unknown distinct from zero, partial provisional or confirmed values, atomic
League Administrator batch entry, and append-only audit history. Public Player statistics remain
deferred behind the accepted authenticated-member visibility policy.

The eighteenth slice adds the localized, read-only member statistics destination. Active League
Administrators, active Team Captains, and Accounts with an approved Player management relationship
can see confirmed scoring ranks and coverage, every Season Player's eligibility-based Game log, and
completed-Game points-first box scores. Provisional and unknown values remain visible without
affecting confirmed aggregates, and official Team scores remain independent of Player point sums.

Production authorization for the bootstrap command, production email and abuse-control setup, persisted random draws, playoff correction conflicts, and the remaining domain surfaces are later slices.
