import {statkeeperCanonicalHash} from '@/courtside/core/statkeeper-canonical-json';
import type {Pool} from 'pg';
import {RuleViolation} from '@/courtside/core/errors';
import {hasStatkeeperAccess} from '@/courtside/core/statkeeper-authority';
import {normalizeStatkeeperProfileDefinition} from '@/courtside/core/statkeeper-profile';
import {normalizePossessionSequences} from '@/courtside/core/statkeeper-possession';
import {projectStatkeeperRevision} from '@/courtside/core/statkeeper-projection';
import type {StatkeeperWorkbench, WorkbenchOccurrence} from '@/courtside/services/statkeeper-workbench';
import {loadStatkeeperAuthority} from './statkeeper-authority';
import {PostgresStatkeeperReviewTransaction} from './statkeeper-review-store';

export async function listStatkeeperLeagues(pool: Pool, actorId: string) {
  return (await pool.query<{id: string; name: string}>(`select l.id, l.name from leagues l where exists
    (select 1 from league_admin_assignments a where a.league_id = l.id and a.user_account_id = $1 and a.revoked_at is null)
    or exists (select 1 from league_statkeeper_assignments a where a.league_id = l.id and a.user_account_id = $1 and a.revoked_at is null)
    order by l.name, l.id`, [actorId])).rows;
}

export async function loadStatkeeperWorkbench(pool: Pool, actorId: string, gameId: string): Promise<StatkeeperWorkbench> {
  const client = await pool.connect();
  try {
    await client.query('begin isolation level repeatable read read only');
    const game = (await client.query<StatkeeperWorkbench['game'] & {sessionId: string | null; activeProfileId: string | null}>(
      `select g.id, s.league_id as "leagueId", s.name as "seasonName", g.home_season_team_id as "homeTeamId", ht.name as "homeTeamName",
      g.away_season_team_id as "awayTeamId", at.name as "awayTeamName", g.home_score as "homeScore", g.away_score as "awayScore",
      g.competition_eligibility_at::text as "eligibilityAt", cs.id as "sessionId", l.active_statkeeping_profile_version_id as "activeProfileId"
      from games g join seasons s on s.id = g.season_id join leagues l on l.id = s.league_id
      join season_teams h on h.id = g.home_season_team_id join teams ht on ht.id = h.team_id
      join season_teams a on a.id = g.away_season_team_id join teams at on at.id = a.team_id
      left join statkeeper_capture_sessions cs on cs.game_id = g.id
      where g.id = $1 and g.status in ('final','forfeit') and g.competition_eligibility_at is not null`, [gameId])).rows[0];
    if (!game || !hasStatkeeperAccess(await loadStatkeeperAuthority(client, game.leagueId, actorId))) throw new RuleViolation('authorization.statkeeper_or_league_admin_required', 'Capture access required');
    const stored = game.sessionId ? await new PostgresStatkeeperReviewTransaction(client, true).loadSession(game.sessionId) : null;
    const profileId = stored?.basis.context.profileVersionId ?? game.activeProfileId;
    const profileRow = profileId ? (await client.query<{version_number: number; definition: unknown}>(
      'select version_number, definition from league_statkeeping_profile_versions where id = $1', [profileId])).rows[0] : null;
    const profile = profileRow ? normalizeStatkeeperProfileDefinition(profileRow.definition).definition : null;
    const participants = (await client.query<StatkeeperWorkbench['participants'][number]>(stored
      ? `select m.roster_membership_id as "rosterMembershipId", m.player_id as "playerId", p.display_name as "displayName",
        m.season_team_id as "seasonTeamId", m.participation_status as "participationStatus"
        from statkeeper_event_ledger_participants m join players p on p.id = m.player_id where m.capture_session_id = $1 order by p.display_name, p.id`
      : `select m.id as "rosterMembershipId", m.player_id as "playerId", p.display_name as "displayName", m.season_team_id as "seasonTeamId", 'appeared' as "participationStatus"
        from roster_memberships m join players p on p.id = m.player_id join games g on g.id = $1
        where m.season_id = g.season_id and m.season_team_id in (g.home_season_team_id, g.away_season_team_id)
        and m.effective_from <= g.competition_eligibility_at and (m.effective_until is null or m.effective_until > g.competition_eligibility_at)
        order by p.display_name, p.id`, [stored ? game.sessionId : gameId])).rows;
    let session: StatkeeperWorkbench['session'] = null;
    if (stored) {
      const progress = (await client.query<{progress_version: string; playback_offset_ms: string; active_period_kind: 'regulation' | 'overtime';
        active_period_ordinal: string; active_clock_state: 'exact' | 'estimated' | 'unavailable'; active_clock_remaining_ms: string | null;
        active_clock_reason: string | null; selected_season_team_id: string | null}>(
        'select progress_version, playback_offset_ms, active_period_kind, active_period_ordinal, active_clock_state, active_clock_remaining_ms, active_clock_reason, selected_season_team_id from statkeeper_capture_sessions where id = $1', [game.sessionId])).rows[0]!;
      const previous = stored.basis.possession.previousBasisId ? (await client.query<{sequences: unknown}>(
        'select sequences from statkeeper_possession_bases where id = $1', [stored.basis.possession.previousBasisId])).rows[0] : null;
      const snapshot = (await client.query<{
        publication_id: string | null; published_occurrences: string[]; ledger_basis_hash: string | null; projection_hash: string | null;
        published_scores: {home: number; away: number} | null; verified_ledger_version: string | null;
      }>(`select s.latest_publication_id as publication_id, v.ledger_basis_hash, v.projection_hash,
        p.canonical_ledger::jsonb->'scores' as published_scores, source.verified_ledger_version,
        array(select occurrence_id from statkeeper_published_occurrences
              where capture_session_id = s.id and disposition = 'active') as published_occurrences
        from statkeeper_capture_sessions s
        left join statkeeper_revision_verifications v on v.capture_session_id = s.id
          and v.working_revision_id = s.working_revision_id and v.ledger_version = $2
        left join statkeeper_publications p on p.publication_id = s.latest_publication_id
        left join statkeeper_publication_sources source on source.publication_id = p.publication_id
        where s.id = $1`, [game.sessionId, stored.basis.context.ledgerVersion])).rows[0]!;
      // Publication advances the head once. Reproduce the verified scores and coverage even
      // if the official result has subsequently been corrected.
      const published = stored.lifecycleStatus === 'published' && snapshot.published_scores;
      const preview = projectStatkeeperRevision(published ? {...stored.basis, scores: published,
        context: {...stored.basis.context, ledgerVersion: Number(snapshot.verified_ledger_version)}} : stored.basis);
      const verification = stored.lifecycleStatus === 'verified' && snapshot.ledger_basis_hash === preview.ledgerBasisHash
        && snapshot.projection_hash === preview.projectionHash
        ? {ledgerBasisHash: snapshot.ledger_basis_hash, projectionHash: snapshot.projection_hash} : null;
      const publishedOccurrences = new Set(snapshot.published_occurrences);
      const occurrences = stored.basis.occurrences.map((record): WorkbenchOccurrence => {
        const p = JSON.parse(record.canonicalPayload);
        const actors = new Map<string, string>();
        for (const event of p.events) for (const actor of event.assignments) actors.set(actor.role_key, actor.player_id);
        return {occurrenceId: record.occurrenceId, publishedEvidence: publishedOccurrences.has(record.occurrenceId),
          revisionId: record.occurrenceRevisionId, revisionNumber: record.revisionNumber, disposition: record.disposition,
          actionKey: p.capture_action_key ?? null, evidenceTimestampMs: p.evidence_timestamp_ms,
          evidenceWindow: p.evidence_window ? {startMs: p.evidence_window.start_ms, endMs: p.evidence_window.end_ms} : null,
          period: p.period, clock: p.clock_annotation.state === 'unavailable' ? {state: 'unavailable', reason: p.clock_annotation.reason}
            : {state: p.clock_annotation.state, remainingMs: p.clock_annotation.remaining_ms, reason: p.clock_annotation.reason},
          participantSelections: [...actors].map(([roleKey, playerId]) => ({roleKey, playerId})), operatorNote: p.operator_note};
      }).sort((a,b) => b.evidenceTimestampMs - a.evidenceTimestampMs || a.occurrenceId.localeCompare(b.occurrenceId));
      session = {id: game.sessionId!, workingRevisionId: stored.basis.workingRevisionId, status: stored.lifecycleStatus, ledgerVersion: stored.basis.context.ledgerVersion,
        recoveryKey: statkeeperCanonicalHash([actorId, game.id, game.sessionId]), publicationId: snapshot.publication_id, verification,
        progressVersion: Number(progress.progress_version), progress: {playbackOffsetMs: Number(progress.playback_offset_ms),
          period: {kind: progress.active_period_kind, ordinal: Number(progress.active_period_ordinal)},
          clock: progress.active_clock_state === 'unavailable' ? {state: 'unavailable', reason: progress.active_clock_reason!}
            : progress.active_clock_state === 'exact' ? {state: 'exact', remainingMs: Number(progress.active_clock_remaining_ms)}
              : {state: 'estimated', remainingMs: Number(progress.active_clock_remaining_ms), reason: progress.active_clock_reason},
          selectedSeasonTeamId: progress.selected_season_team_id}, videoId: stored.basis.media.providerAssetId,
        possession: stored.basis.possession.sequences, previousPossession: previous ? normalizePossessionSequences(previous.sequences) : null,
        occurrences, coverage: stored.basis.coverage.declarations,
        preview: {readyForVerification: preview.readyForVerification, playerLines: preview.playerLines, teams: preview.teams, warnings: preview.warnings, coverageStale: preview.coverageStale, discrepancyAcceptanceRequired: preview.discrepancyAcceptanceRequired}};
    }
    await client.query('commit');
    return {game: {id: game.id, leagueId: game.leagueId, seasonName: game.seasonName, homeTeamId: game.homeTeamId, homeTeamName: game.homeTeamName,
      awayTeamId: game.awayTeamId, awayTeamName: game.awayTeamName, homeScore: game.homeScore, awayScore: game.awayScore, eligibilityAt: game.eligibilityAt},
      profileVersionId: profileId, profileVersionNumber: profileRow?.version_number ?? null, profile, participants, session};
  } catch (error) { await client.query('rollback'); throw error; } finally { client.release(); }
}
