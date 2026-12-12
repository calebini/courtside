#!/usr/bin/env python3
"""Verify Courtside repository shape and accepted source-of-truth invariants."""

from __future__ import annotations

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
REQUIRED_FILES = (
    "README.md",
    "AGENTS.md",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "specs/overview.md",
    "specs/architecture.md",
    "specs/authentication.md",
    "specs/public-portal.md",
    "specs/rosters.md",
    "specs/player-management.md",
    "specs/season-setup.md",
    "specs/team-setup.md",
    "specs/venues.md",
    "specs/season-configuration.md",
    "specs/admin-information-architecture.md",
    "specs/role-administration.md",
    "specs/season-deletion.md",
    "specs/player-stat-lines.md",
    "specs/member-statistics.md",
    "specs/statkeeper.md",
    "specs/statkeeper-capture-experience.md",
    "specs/statkeeper-initial-delivery.md",
    "specs/statkeeper-interfaces.md",
    "specs/lifecycle.md",
    "specs/invariants.md",
    "specs/config.md",
    "specs/tech-stack.md",
    "specs/decisions/0001-ratify-core-domain.md",
    "specs/decisions/0002-adopt-initial-tech-stack.md",
    "specs/decisions/0003-use-node-postgres-transactions.md",
    "specs/decisions/0004-deliver-authenticated-admin-slice.md",
    "specs/decisions/0005-deliver-game-scheduling-and-start.md",
    "specs/decisions/0006-deliver-forfeits-and-result-corrections.md",
    "specs/decisions/0007-deliver-public-league-portal.md",
    "specs/decisions/0008-deliver-players-and-rosters.md",
    "specs/decisions/0009-deliver-account-onboarding.md",
    "specs/decisions/0010-deliver-staging-administrator-bootstrap.md",
    "specs/decisions/0011-deliver-season-setup.md",
    "specs/decisions/0012-deliver-team-setup.md",
    "specs/decisions/0013-deliver-venue-administration.md",
    "specs/decisions/0014-deliver-pre-freeze-season-configuration.md",
    "specs/decisions/0015-reorganize-league-administration.md",
    "specs/decisions/0016-deliver-role-administration.md",
    "specs/decisions/0017-deliver-unused-season-deletion.md",
    "specs/decisions/0018-deliver-player-points.md",
    "specs/decisions/0019-deliver-member-player-statistics.md",
    "specs/decisions/0020-contain-storage-and-recovery.md",
    "specs/decisions/0021-defer-statkeeper-review-restructuring.md",
    "specs/decisions/0022-deliver-statkeeper-event-ledger-foundation.md",
    "specs/decisions/0023-deliver-statkeeper-capture-session-preflight.md",
    "specs/decisions/0024-deliver-statkeeper-occurrence-capture.md",
    "specs/decisions/0025-deliver-statkeeper-authority-and-game-queue.md",
    "specs/decisions/0026-deliver-statkeeper-possession-control.md",
    "specs/decisions/0027-deliver-statkeeper-occurrence-corrections.md",
    "specs/decisions/0028-deliver-statkeeper-review-and-preview.md",
    "specs/decisions/0029-deliver-statkeeper-capture-workbench.md",
    "specs/decisions/0030-separate-statkeeper-and-league-ownership.md",
    "specs/decisions/0031-deliver-statkeeper-participation-corrections.md",
    "specs/decisions/0032-verify-statkeeper-revisions.md",
    "specs/decisions/0033-persist-generic-player-stat-values.md",
    "specs/decisions/0034-publish-statkeeper-revisions.md",
    "specs/decisions/0035-deliver-member-statkeeper-evidence.md",
    "specs/decisions/0036-correct-published-statkeeper-revisions.md",
    "specs/repo-standard.md",
    "docs/development.md",
    "docs/operations.md",
    "src/courtside/core/standings.ts",
    "src/courtside/services/finalize-game.ts",
    "src/courtside/services/resolve-authenticated-account.ts",
    "src/courtside/services/manage-game.ts",
    "src/courtside/services/manage-roster.ts",
    "src/courtside/services/provision-user-account.ts",
    "src/courtside/services/bootstrap-league.ts",
    "src/courtside/services/create-season.ts",
    "src/courtside/services/manage-season-teams.ts",
    "src/courtside/services/manage-venue.ts",
    "src/courtside/services/update-season-configuration.ts",
    "src/courtside/services/manage-role-assignments.ts",
    "src/courtside/services/delete-season.ts",
    "src/courtside/services/manage-player-points.ts",
    "src/courtside/services/manage-player-photo.ts",
    "src/courtside/services/password-recovery-authorization.ts",
    "src/courtside/services/record-statkeeper-event.ts",
    "src/courtside/services/activate-statkeeper-profile.ts",
    "src/courtside/services/start-statkeeper-session.ts",
    "src/courtside/services/record-statkeeper-occurrence.ts",
    "src/courtside/services/read-statkeeper-game-queue.ts",
    "src/courtside/services/set-statkeeper-possession.ts",
    "src/courtside/services/correct-statkeeper-occurrence.ts",
    "src/courtside/services/review-statkeeper-session.ts",
    "src/courtside/services/publish-statkeeper-revision.ts",
    "src/courtside/services/manage-statkeeper-correction.ts",
    "src/courtside/services/read-member-evidence.ts",
    "src/courtside/services/save-statkeeper-progress.ts",
    "src/courtside/services/statkeeper-workbench.ts",
    "src/courtside/core/statkeeper-workbench-input.ts",
    "src/courtside/adapters/postgres/statkeeper-progress-store.ts",
    "src/courtside/adapters/postgres/statkeeper-workbench-store.ts",
    "src/courtside/adapters/youtube/iframe-player.ts",
    "src/courtside/adapters/youtube/evidence-target.ts",
    "src/app/[locale]/statkeeper/page.tsx",
    "src/app/[locale]/statkeeper/actions.ts",
    "src/app/[locale]/statkeeper/session.ts",
    "src/app/[locale]/statkeeper/workbench.tsx",
    "src/app/[locale]/statkeeper/video.tsx",
    "src/app/[locale]/statkeeper/workbench.css",
    "src/app/[locale]/statkeeper/access-link.tsx",
    "tests/unit/statkeeper-workbench-input.test.ts",
    "tests/unit/statkeeper-workbench-actions.test.ts",
    "tests/e2e/statkeeper-workbench.spec.ts",
    "src/courtside/core/statkeeper-coverage.ts",
    "src/courtside/core/statkeeper-projection.ts",
    "src/courtside/adapters/postgres/statkeeper-review-store.ts",
    "src/courtside/adapters/postgres/statkeeper-publication-store.ts",
    "src/courtside/adapters/postgres/statkeeper-correction-store.ts",
    "src/courtside/core/player-stat-line.ts",
    "src/courtside/core/statkeeper-canonical-json.ts",
    "src/courtside/core/statkeeper-event-ledger.ts",
    "src/courtside/core/statkeeper-profile.ts",
    "src/courtside/core/statkeeper-capture.ts",
    "src/courtside/core/statkeeper-authority.ts",
    "src/courtside/core/statkeeper-game-queue.ts",
    "src/courtside/core/statkeeper-possession.ts",
    "src/courtside/core/statkeeper-media.ts",
    "src/courtside/core/member-statistics.ts",
    "src/courtside/core/league-bootstrap.ts",
    "src/courtside/core/season-setup.ts",
    "src/courtside/core/team-setup.ts",
    "src/courtside/core/venue.ts",
    "src/courtside/core/pre-freeze-season-configuration.ts",
    "src/courtside/adapters/postgres/bootstrap-league-store.ts",
    "src/courtside/adapters/postgres/season-setup-store.ts",
    "src/courtside/adapters/postgres/season-team-store.ts",
    "src/courtside/adapters/postgres/venue-store.ts",
    "src/courtside/adapters/postgres/season-configuration-store.ts",
    "src/courtside/adapters/postgres/role-assignment-store.ts",
    "src/courtside/adapters/postgres/role-administration-dashboard-store.ts",
    "src/courtside/adapters/postgres/season-deletion-store.ts",
    "src/courtside/adapters/postgres/player-points-store.ts",
    "src/courtside/adapters/postgres/statkeeper-event-ledger-store.ts",
    "src/courtside/adapters/postgres/statkeeper-preflight-store.ts",
    "src/courtside/adapters/postgres/statkeeper-occurrence-store.ts",
    "src/courtside/adapters/postgres/statkeeper-authority.ts",
    "src/courtside/adapters/postgres/statkeeper-game-queue-store.ts",
    "src/courtside/adapters/postgres/statkeeper-possession-store.ts",
    "src/courtside/adapters/postgres/statkeeper-possession-basis.ts",
    "src/courtside/adapters/postgres/statkeeper-occurrence-correction-store.ts",
    "src/courtside/adapters/postgres/player-points-dashboard-store.ts",
    "src/courtside/adapters/postgres/member-statistics-store.ts",
    "src/courtside/adapters/postgres/member-evidence.ts",
    "src/courtside/adapters/postgres/password-recovery-authorization-store.ts",
    "src/courtside/adapters/postgres/finalize-game-store.ts",
    "src/courtside/adapters/postgres/game-operation-store.ts",
    "src/courtside/adapters/postgres/public-league-store.ts",
    "src/courtside/adapters/postgres/roster-management-store.ts",
    "src/courtside/adapters/postgres/roster-dashboard-store.ts",
    "src/courtside/adapters/temporal/scheduled-instant-resolver.ts",
    "src/courtside/adapters/images/sharp-profile-photo-processor.ts",
    "src/courtside/adapters/next/password-recovery-cookie.ts",
    "src/courtside/adapters/supabase/player-photo-storage.ts",
    "src/app/icon.svg",
    "src/app/[locale]/admin/layout.tsx",
    "src/app/[locale]/admin/admin-session.ts",
    "src/app/[locale]/admin/admin-navigation.tsx",
    "src/app/[locale]/admin/admin-context.ts",
    "src/app/[locale]/admin/admin-shared.tsx",
    "src/app/[locale]/admin/game-controls.tsx",
    "src/app/[locale]/admin/setup-controls.tsx",
    "src/app/[locale]/admin/games/page.tsx",
    "src/app/[locale]/admin/setup/page.tsx",
    "src/app/[locale]/stats/page.tsx",
    "src/app/[locale]/stats/evidence-player.tsx",
    "src/app/[locale]/stats/evidence.css",
    "supabase/migrations/20260807190000_initial_game_result_slice.sql",
    "supabase/migrations/20260807210000_game_scheduling_and_start.sql",
    "supabase/migrations/20260808010000_forfeits_and_result_corrections.sql",
    "supabase/migrations/20260808120000_players_and_rosters.sql",
    "supabase/migrations/20260808180000_player_management_and_profiles.sql",
    "supabase/migrations/20260809100000_account_onboarding.sql",
    "supabase/migrations/20260816043000_season_setup.sql",
    "supabase/migrations/20260816050000_team_setup.sql",
    "supabase/migrations/20260816060000_venue_administration.sql",
    "supabase/migrations/20260816070000_pre_freeze_standings_configuration.sql",
    "supabase/migrations/20260816210000_role_administration.sql",
    "supabase/migrations/20260817120000_player_points_stat_lines.sql",
    "supabase/migrations/20260824100000_storage_and_recovery_containment.sql",
    "supabase/migrations/20260830120000_statkeeper_event_ledger_foundation.sql",
    "supabase/migrations/20260831120000_statkeeper_capture_session_preflight.sql",
    "supabase/migrations/20260902120000_statkeeper_occurrence_capture.sql",
    "supabase/migrations/20260903120000_statkeeper_assignment_identity.sql",
    "supabase/migrations/20260903130000_statkeeper_possession_bases.sql",
    "supabase/migrations/20260904120000_statkeeper_occurrence_corrections.sql",
    "supabase/migrations/20260905120000_statkeeper_review_coverage.sql",
    "supabase/migrations/20261208120000_statkeeper_participation_changes.sql",
    "supabase/migrations/20261211120000_statkeeper_revision_verifications.sql",
    "supabase/migrations/20261212120000_player_stat_values.sql",
    "supabase/migrations/20261212130000_statkeeper_publications.sql",
    "supabase/migrations/20261212140000_statkeeper_publication_corrections.sql",
    "tests/unit/statkeeper-projection.test.ts",
    "tests/unit/youtube-evidence-target.test.ts",
    "tests/fixtures/statkeeper-projection.ts",
    "tests/fixtures/statkeeper-projection-canonical.json",
    "tests/unit/standings.test.ts",
    "tests/unit/roster.test.ts",
    "tests/unit/authentication.test.ts",
    "tests/unit/league-bootstrap.test.ts",
    "tests/unit/bootstrap-league-service.test.ts",
    "tests/unit/season-setup.test.ts",
    "tests/unit/team-setup.test.ts",
    "tests/unit/venue.test.ts",
    "tests/unit/season-configuration.test.ts",
    "tests/unit/admin-context.test.ts",
    "tests/unit/role-assignments.test.ts",
    "tests/unit/season-deletion.test.ts",
    "tests/unit/player-stat-line.test.ts",
    "tests/unit/statkeeper-canonical-json.test.ts",
    "tests/unit/statkeeper-event-ledger.test.ts",
    "tests/unit/record-statkeeper-event-service.test.ts",
    "tests/unit/statkeeper-profile.test.ts",
    "tests/unit/statkeeper-media.test.ts",
    "tests/unit/statkeeper-capture.test.ts",
    "tests/unit/statkeeper-game-queue.test.ts",
    "tests/unit/statkeeper-possession.test.ts",
    "tests/unit/member-statistics.test.ts",
    "tests/unit/password-recovery-authorization.test.ts",
    "tests/unit/player-photo-security.test.ts",
    "tests/unit/profile-photo-processor.test.ts",
    "tests/integration/account-onboarding.postgres.test.ts",
    "tests/integration/bootstrap-league.postgres.test.ts",
    "tests/integration/create-season.postgres.test.ts",
    "tests/integration/manage-season-teams.postgres.test.ts",
    "tests/integration/manage-venue.postgres.test.ts",
    "tests/integration/update-season-configuration.postgres.test.ts",
    "tests/integration/finalize-game.postgres.test.ts",
    "tests/integration/manage-game.postgres.test.ts",
    "tests/integration/public-league-store.postgres.test.ts",
    "tests/integration/manage-roster.postgres.test.ts",
    "tests/integration/manage-role-assignments.postgres.test.ts",
    "tests/integration/delete-season.postgres.test.ts",
    "tests/integration/manage-player-points.postgres.test.ts",
    "tests/integration/member-statistics-store.postgres.test.ts",
    "tests/integration/password-recovery-authorization.postgres.test.ts",
    "tests/integration/record-statkeeper-event.postgres.test.ts",
    "tests/integration/statkeeper-preflight.postgres.test.ts",
    "tests/integration/record-statkeeper-occurrence.postgres.test.ts",
    "tests/integration/statkeeper-authority-queue.postgres.test.ts",
    "tests/e2e/admin-finalization.spec.ts",
    "tests/e2e/account-onboarding.spec.ts",
    "tests/e2e/roster-management.spec.ts",
    "tests/e2e/role-administration.spec.ts",
    "tests/e2e/season-deletion.spec.ts",
    "supabase/seed.sql",
    ".github/workflows/ci.yml",
)
ACCEPTED_SPECS = (
    "specs/overview.md",
    "specs/architecture.md",
    "specs/authentication.md",
    "specs/public-portal.md",
    "specs/rosters.md",
    "specs/player-management.md",
    "specs/season-setup.md",
    "specs/team-setup.md",
    "specs/venues.md",
    "specs/season-configuration.md",
    "specs/admin-information-architecture.md",
    "specs/role-administration.md",
    "specs/season-deletion.md",
    "specs/player-stat-lines.md",
    "specs/member-statistics.md",
    "specs/lifecycle.md",
    "specs/invariants.md",
    "specs/config.md",
    "specs/tech-stack.md",
    "specs/decisions/0001-ratify-core-domain.md",
    "specs/decisions/0002-adopt-initial-tech-stack.md",
    "specs/decisions/0003-use-node-postgres-transactions.md",
    "specs/decisions/0004-deliver-authenticated-admin-slice.md",
    "specs/decisions/0005-deliver-game-scheduling-and-start.md",
    "specs/decisions/0006-deliver-forfeits-and-result-corrections.md",
    "specs/decisions/0007-deliver-public-league-portal.md",
    "specs/decisions/0008-deliver-players-and-rosters.md",
    "specs/decisions/0009-deliver-account-onboarding.md",
    "specs/decisions/0010-deliver-staging-administrator-bootstrap.md",
    "specs/decisions/0011-deliver-season-setup.md",
    "specs/decisions/0012-deliver-team-setup.md",
    "specs/decisions/0013-deliver-venue-administration.md",
    "specs/decisions/0014-deliver-pre-freeze-season-configuration.md",
    "specs/decisions/0015-reorganize-league-administration.md",
    "specs/decisions/0016-deliver-role-administration.md",
    "specs/decisions/0017-deliver-unused-season-deletion.md",
    "specs/decisions/0018-deliver-player-points.md",
    "specs/decisions/0019-deliver-member-player-statistics.md",
    "specs/decisions/0020-contain-storage-and-recovery.md",
    "specs/decisions/0021-defer-statkeeper-review-restructuring.md",
    "specs/decisions/0022-deliver-statkeeper-event-ledger-foundation.md",
    "specs/decisions/0023-deliver-statkeeper-capture-session-preflight.md",
    "specs/decisions/0024-deliver-statkeeper-occurrence-capture.md",
    "specs/decisions/0025-deliver-statkeeper-authority-and-game-queue.md",
    "specs/decisions/0026-deliver-statkeeper-possession-control.md",
    "specs/decisions/0027-deliver-statkeeper-occurrence-corrections.md",
    "specs/decisions/0028-deliver-statkeeper-review-and-preview.md",
    "specs/decisions/0030-separate-statkeeper-and-league-ownership.md",
    "specs/decisions/0031-deliver-statkeeper-participation-corrections.md",
    "specs/decisions/0032-verify-statkeeper-revisions.md",
    "specs/decisions/0033-persist-generic-player-stat-values.md",
    "specs/decisions/0034-publish-statkeeper-revisions.md",
    "specs/decisions/0035-deliver-member-statkeeper-evidence.md",
    "specs/decisions/0036-correct-published-statkeeper-revisions.md",
)
STATKEEPER_EXPERIENCE_SPEC = "specs/statkeeper-capture-experience.md"
STATKEEPER_DELIVERY_SPEC = "specs/statkeeper-initial-delivery.md"
STATKEEPER_EXPERIENCE_IDS = tuple(f"CX-{number:02d}" for number in range(1, 15))
TEMPLATE_MARKERS = tuple(
    "{{" + name + "}}" for name in ("component_slug", "package_name", "Component Name")
)
IGNORED_DIRECTORY_NAMES = {
    ".git",
    ".next",
    ".turbo",
    "coverage",
    "node_modules",
}


def main() -> int:
    errors: list[str] = []

    for relative_path in REQUIRED_FILES:
        path = ROOT / relative_path
        if not path.is_file():
            errors.append(f"missing required file: {relative_path}")

    for relative_path in ACCEPTED_SPECS:
        path = ROOT / relative_path
        if path.is_file() and "- Status: accepted" not in path.read_text(encoding="utf-8"):
            errors.append(f"accepted source of truth lost accepted status: {relative_path}")

    experience_path = ROOT / STATKEEPER_EXPERIENCE_SPEC
    delivery_path = ROOT / STATKEEPER_DELIVERY_SPEC
    if experience_path.is_file() and delivery_path.is_file():
        experience_content = experience_path.read_text(encoding="utf-8")
        delivery_content = delivery_path.read_text(encoding="utf-8")
        for invariant_id in STATKEEPER_EXPERIENCE_IDS:
            if experience_content.count(f"`{invariant_id}`") != 1:
                errors.append(
                    f"Statkeeper experience invariant must be declared exactly once: {invariant_id}"
                )
            if f"`{invariant_id}`" not in delivery_content:
                errors.append(
                    f"Statkeeper delivery traceability is missing experience invariant: {invariant_id}"
                )
        if "## Deferred Experience Scope" not in experience_content:
            errors.append("Statkeeper experience spec lost its explicit deferred boundary")
        if "## Explicitly Deferred" not in delivery_content:
            errors.append("Statkeeper delivery spec lost its explicit deferred boundary")

    for path in ROOT.rglob("*"):
        if not path.is_file() or any(part in IGNORED_DIRECTORY_NAMES for part in path.parts):
            continue
        if "supabase" in path.parts and any(part in {".branches", ".temp"} for part in path.parts):
            continue
        try:
            content = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue
        for marker in TEMPLATE_MARKERS:
            if marker in content:
                errors.append(f"unresolved template marker {marker!r} in {path.relative_to(ROOT)}")

    if errors:
        for error in errors:
            print(f"ERROR: {error}")
        return 1

    print("Repository verification passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
