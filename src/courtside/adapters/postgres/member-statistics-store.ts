import type {Pool, PoolClient} from 'pg';
import {normalizeStatkeeperProfileDefinition, type StatkeeperProfileDefinition} from '@/courtside/core/statkeeper-profile';
import {projectMemberLine, readPublishedValueEvidence, type MemberEvidence,
  type MemberEvidenceSelection, type MemberPublishedValue} from '@/courtside/services/read-member-evidence';
import {loadMemberContributions} from './member-evidence';

import type {GamePhase} from '@/courtside/core/game';
import {
  calculateMemberLeaderboard,
  type MemberLeaderboardRow
} from '@/courtside/core/member-statistics';
import type {PlayerStatVerification} from '@/courtside/core/player-stat-line';

export interface MemberStatisticsLeague {
  readonly id: string;
  readonly name: string;
  readonly timezone: string;
}

export interface MemberStatisticsSeasonChoice {
  readonly id: string;
  readonly name: string;
}

export interface MemberBoxScoreEntry {
  readonly rosterMembershipId: string;
  readonly playerId: string;
  readonly playerName: string;
  readonly seasonTeamId: string;
  readonly teamName: string;
  readonly points: number | null;
  readonly partialPoints?: boolean;
  readonly publishedValues: readonly MemberPublishedValue[];
  readonly verificationStatus: PlayerStatVerification | null;
}

export interface MemberCompletedGame {
  readonly id: string;
  readonly phase: GamePhase;
  readonly status: 'final' | 'forfeit';
  readonly scheduledAt: Date;
  readonly finalizedAt: Date;
  readonly homeSeasonTeamId: string;
  readonly homeTeamName: string;
  readonly homeScore: number;
  readonly awaySeasonTeamId: string;
  readonly awayTeamName: string;
  readonly awayScore: number;
  readonly homePlayers: readonly MemberBoxScoreEntry[];
  readonly awayPlayers: readonly MemberBoxScoreEntry[];
}

export interface MemberPlayerGameLogEntry {
  readonly gameId: string;
  readonly scheduledAt: Date;
  readonly status: 'final' | 'forfeit';
  readonly seasonTeamId: string;
  readonly teamName: string;
  readonly opponentTeamName: string;
  readonly teamScore: number;
  readonly opponentScore: number;
  readonly points: number | null;
  readonly partialPoints?: boolean;
  readonly publishedValues: readonly MemberPublishedValue[];
  readonly verificationStatus: PlayerStatVerification | null;
}

export interface MemberPlayerSummary {
  readonly id: string;
  readonly displayName: string;
  readonly teamNames: readonly string[];
  readonly leaderboard: MemberLeaderboardRow | null;
  readonly gameLog: readonly MemberPlayerGameLogEntry[];
}

export interface MemberStatisticsSeason {
  readonly id: string;
  readonly name: string;
  readonly leaderboard: readonly MemberLeaderboardRow[];
  readonly players: readonly MemberPlayerSummary[];
  readonly completedGames: readonly MemberCompletedGame[];
}

export interface MemberStatisticsDashboard {
  readonly evidence?: MemberEvidence;
  readonly hasAccess: boolean;
  readonly hasAdministrativeAccess: boolean;
  readonly league: MemberStatisticsLeague | null;
  readonly seasons: readonly MemberStatisticsSeasonChoice[];
  readonly selectedSeason: MemberStatisticsSeason | null;
}

interface LeagueRow {
  id: string;
  name: string;
  timezone: string;
  is_admin: boolean;
}

interface SeasonRow {
  id: string;
  name: string;
}

interface DirectoryRow {
  player_id: string;
  player_name: string;
  team_name: string;
}

interface GameRow {
  id: string;
  phase: GamePhase;
  status: 'final' | 'forfeit';
  scheduled_at: Date;
  finalized_at: Date;
  home_season_team_id: string;
  home_team_name: string;
  home_score: number;
  away_season_team_id: string;
  away_team_name: string;
  away_score: number;
}

interface EligiblePlayerRow {
  game_id: string;
  roster_membership_id: string;
  player_id: string;
  player_name: string;
  season_team_id: string;
  team_name: string;
  points: number | null;
  line_id: string | null;
  withdrawn: boolean;
  publication_id: string | null;
  profile_version_id: string | null;
  stat_values: Parameters<typeof projectMemberLine>[2] | null;
  verification_status: PlayerStatVerification | null;
}

export class PostgresMemberStatisticsStore {
  constructor(private readonly pool: Pool) {}

  private async loadAccessibleLeague(accountId: string, database: Pool | PoolClient = this.pool): Promise<LeagueRow | null> {
    const result = await database.query<LeagueRow>(
      `with accessible_leagues as (
         select laa.league_id, true as is_admin
           from league_admin_assignments laa
          where laa.user_account_id = $1 and laa.revoked_at is null
         union all
         select lsa.league_id, false as is_admin
           from league_statkeeper_assignments lsa
          where lsa.user_account_id = $1 and lsa.revoked_at is null
         union all
         select s.league_id, false as is_admin
           from season_team_captain_assignments stca
           join season_teams st on st.id = stca.season_team_id
           join seasons s on s.id = st.season_id
          where stca.user_account_id = $1 and stca.revoked_at is null
         union all
         select p.league_id, false as is_admin
           from player_management_relationships pmr
           join players p on p.id = pmr.player_id
          where pmr.user_account_id = $1 and pmr.status = 'approved'
       )
       select l.id, l.name, l.timezone, bool_or(al.is_admin) as is_admin
         from accessible_leagues al
         join leagues l on l.id = al.league_id
        group by l.id, l.name, l.timezone
        order by l.name, l.id
        limit 1`,
      [accountId]
    );
    return result.rows[0] ?? null;
  }

  async hasAccess(accountId: string) {
    return (await this.loadAccessibleLeague(accountId)) !== null;
  }

  async load(accountId: string, requestedSeasonId?: string, selection?: MemberEvidenceSelection): Promise<MemberStatisticsDashboard> {
    const client = await this.pool.connect();
    try {
      await client.query('begin isolation level repeatable read read only');
      const dashboard = await this.loadSnapshot(client, accountId, requestedSeasonId, selection);
      await client.query('commit');
      return dashboard;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally { client.release(); }
  }

  private async loadSnapshot(client: PoolClient, accountId: string, requestedSeasonId?: string,
    selection?: MemberEvidenceSelection): Promise<MemberStatisticsDashboard> {
    const league = await this.loadAccessibleLeague(accountId, client);
    const denied = selection ? {evidence: {status: 'inaccessible' as const}} : {};
    if (!league) {
      return {
        ...denied,
        hasAccess: false,
        hasAdministrativeAccess: false,
        league: null,
        seasons: [],
        selectedSeason: null
      };
    }

    const seasonResult = await client.query<SeasonRow>(
      `select id, name
         from seasons
        where league_id = $1
        order by created_at desc, id`,
      [league.id]
    );
    const seasonRow = seasonResult.rows.find((season) => season.id === requestedSeasonId) ??
      seasonResult.rows[0] ?? null;
    const base = {
      hasAccess: true,
      hasAdministrativeAccess: league.is_admin,
      league: {id: league.id, name: league.name, timezone: league.timezone},
      seasons: seasonResult.rows
    };
    if (!seasonRow) return {...base, ...denied, selectedSeason: null};

    const directoryResult = await client.query<DirectoryRow>(
      `select distinct p.id as player_id, p.display_name as player_name, t.name as team_name
         from roster_memberships rm
         join players p on p.id = rm.player_id
         join season_teams st on st.id = rm.season_team_id
         join teams t on t.id = st.team_id
        where rm.season_id = $1
        order by p.display_name, p.id, t.name`,
      [seasonRow.id]
    );
    const gameResult = await client.query<GameRow>(
      `select g.id, g.phase, g.status, g.scheduled_at, g.finalized_at,
              g.home_season_team_id, ht.name as home_team_name, g.home_score,
              g.away_season_team_id, at.name as away_team_name, g.away_score
         from games g
         join season_teams hst on hst.id = g.home_season_team_id
         join teams ht on ht.id = hst.team_id
         join season_teams ast on ast.id = g.away_season_team_id
         join teams at on at.id = ast.team_id
        where g.season_id = $1 and g.status in ('final', 'forfeit')
        order by g.finalized_at desc, g.scheduled_at desc, g.id`,
      [seasonRow.id]
    );
    const eligibleResult = await client.query<EligiblePlayerRow>(
      `select g.id as game_id, rm.id as roster_membership_id,
              p.id as player_id, p.display_name as player_name,
              rm.season_team_id, t.name as team_name,
              psl.id as line_id, psl.points, psl.verification_status, psl.publication_id,
              published.profile_version_id, published.stat_values,
              -- Only empty published lines need a withdrawal check. Never consult draft participation.
              case when psl.publication_id is not null and published.stat_values is null then exists (
                select 1 from statkeeper_publications pub
                where pub.publication_id = psl.publication_id and pub.previous_publication_id is not null
                  and pub.canonical_ledger::jsonb->'participation' @> jsonb_build_array(jsonb_build_object(
                    'roster_membership_id', rm.id, 'status', 'did_not_play'))
              ) else false end as withdrawn
         from games g
         join roster_memberships rm
           on rm.season_id = g.season_id
          and rm.season_team_id in (g.home_season_team_id, g.away_season_team_id)
          and rm.effective_from <= g.competition_eligibility_at
          and (rm.effective_until is null or rm.effective_until > g.competition_eligibility_at)
         join players p on p.id = rm.player_id
         join season_teams st on st.id = rm.season_team_id
         join teams t on t.id = st.team_id
         left join player_stat_lines psl
           on psl.game_id = g.id and psl.roster_membership_id = rm.id
         left join lateral (
           select v.profile_version_id, jsonb_agg(jsonb_build_object(
             'valueId', v.id, 'statKey', v.stat_key, 'recordedValue', v.recorded_value,
             'coverageStatus', v.coverage_status)) as stat_values
           from player_stat_values v
           where v.player_stat_line_id = psl.id and v.publication_id = psl.publication_id
           group by v.profile_version_id
         ) published on true
        where g.season_id = $1
          and g.status in ('final', 'forfeit')
          and g.competition_eligibility_at is not null
        order by g.finalized_at desc, g.id, rm.season_team_id, p.display_name, p.id`,
      [seasonRow.id]
    );

    // Validate each pinned version once for the season. Never substitute the active profile.
    const profileIds = [...new Set(eligibleResult.rows.flatMap(row => row.profile_version_id ? [row.profile_version_id] : []))];
    const profiles = new Map<string, {id: string; definition: StatkeeperProfileDefinition}>();
    if (profileIds.length) {
      const result = await client.query<{id: string; definition: unknown; content_hash: string}>(
        'select id, definition, content_hash from league_statkeeping_profile_versions where league_id = $1 and id = any($2::uuid[])',
        [league.id, profileIds]);
      for (const row of result.rows) {
        const profile = normalizeStatkeeperProfileDefinition(row.definition);
        if (profile.contentHash !== row.content_hash) throw new Error('Invalid published profile hash');
        profiles.set(row.id, {id: row.id, definition: profile.definition});
      }
    }
    const lines = new Map<string, ReturnType<typeof projectMemberLine>>();
    for (const row of eligibleResult.rows) {
      if (row.withdrawn || !row.line_id || !row.verification_status) continue;
      const profile = row.profile_version_id ? profiles.get(row.profile_version_id) : null;
      if (row.publication_id && !profile) throw new Error('Missing published league profile');
      lines.set(row.line_id, projectMemberLine({
        gameId: row.game_id, playerId: row.player_id, playerStatLineId: row.line_id,
        verificationStatus: row.verification_status, publicationId: row.publication_id, manualPoints: row.points
      }, profile ?? null, row.stat_values ?? []));
    }

    // A bad Season may fall back for browsing, but never for resolving a direct evidence link.
    const selectedLine = selection && (requestedSeasonId === undefined || requestedSeasonId === seasonRow.id)
      ? lines.get(selection.playerStatLineId) : undefined;
    const evidence = selection && await readPublishedValueEvidence(selection, selectedLine, value =>
      loadMemberContributions(client, league.id, value, profiles.get(value.profileVersionId)!.definition));
    function surfaceValues(row: EligiblePlayerRow, surface: 'box' | 'log') {
      const line = row.line_id ? lines.get(row.line_id) : undefined;
      const publishedValues = line?.[surface] ?? [];
      const points = publishedValues.find(value => value.valueId === line?.points?.valueId);
      return {
        publishedValues,
        points: points?.recordedValue ?? row.points,
        ...(points?.coverageStatus === 'partial' ? {partialPoints: true} : {}),
        verificationStatus: !row.publication_id || points ? row.verification_status : null
      };
    }
    const leaderboard = calculateMemberLeaderboard(eligibleResult.rows.map(row => {
      const points = row.line_id ? lines.get(row.line_id)?.points : null;
      return {
        gameId: row.game_id, playerId: row.player_id, playerName: row.player_name,
        points: points?.coverageStatus === 'complete' ? points.recordedValue : row.points,
        verificationStatus: row.withdrawn ? null : row.verification_status
      };
    }));
    const leaderboardByPlayer = new Map(leaderboard.map((row) => [row.playerId, row]));
    const eligibleByGame = new Map<string, EligiblePlayerRow[]>();
    for (const row of eligibleResult.rows) {
      const entries = eligibleByGame.get(row.game_id) ?? [];
      entries.push(row);
      eligibleByGame.set(row.game_id, entries);
    }

    const completedGames: MemberCompletedGame[] = gameResult.rows.map((game) => {
      const entries = eligibleByGame.get(game.id) ?? [];
      const mapEntry = (row: EligiblePlayerRow): MemberBoxScoreEntry => ({
        rosterMembershipId: row.roster_membership_id,
        playerId: row.player_id,
        playerName: row.player_name,
        seasonTeamId: row.season_team_id,
        teamName: row.team_name,
        ...surfaceValues(row, 'box')
      });
      return {
        id: game.id,
        phase: game.phase,
        status: game.status,
        scheduledAt: game.scheduled_at,
        finalizedAt: game.finalized_at,
        homeSeasonTeamId: game.home_season_team_id,
        homeTeamName: game.home_team_name,
        homeScore: game.home_score,
        awaySeasonTeamId: game.away_season_team_id,
        awayTeamName: game.away_team_name,
        awayScore: game.away_score,
        homePlayers: entries.filter((row) => row.season_team_id === game.home_season_team_id).map(mapEntry),
        awayPlayers: entries.filter((row) => row.season_team_id === game.away_season_team_id).map(mapEntry)
      };
    });
    const gamesById = new Map(completedGames.map((game) => [game.id, game]));
    const teamsByPlayer = new Map<string, Set<string>>();
    for (const row of directoryResult.rows) {
      const teams = teamsByPlayer.get(row.player_id) ?? new Set<string>();
      teams.add(row.team_name);
      teamsByPlayer.set(row.player_id, teams);
    }
    const directoryPlayers = new Map(directoryResult.rows.map((row) => [row.player_id, row.player_name]));
    const players: MemberPlayerSummary[] = [...directoryPlayers.entries()].map(([playerId, displayName]) => ({
      id: playerId,
      displayName,
      teamNames: [...(teamsByPlayer.get(playerId) ?? [])].sort((left, right) => left.localeCompare(right)),
      leaderboard: leaderboardByPlayer.get(playerId) ?? null,
      gameLog: eligibleResult.rows
        .filter((row) => row.player_id === playerId)
        .map((row): MemberPlayerGameLogEntry | null => {
          const game = gamesById.get(row.game_id);
          if (!game) return null;
          const isHome = row.season_team_id === game.homeSeasonTeamId;
          return {
            gameId: game.id,
            scheduledAt: game.scheduledAt,
            status: game.status,
            seasonTeamId: row.season_team_id,
            teamName: row.team_name,
            opponentTeamName: isHome ? game.awayTeamName : game.homeTeamName,
            teamScore: isHome ? game.homeScore : game.awayScore,
            opponentScore: isHome ? game.awayScore : game.homeScore,
            ...surfaceValues(row, 'log')
          };
        })
        .filter((entry): entry is MemberPlayerGameLogEntry => entry !== null)
    }));
    players.sort((left, right) => left.displayName.localeCompare(right.displayName, undefined, {sensitivity: 'base'}) || left.id.localeCompare(right.id));

    return {
      ...base,
      ...(evidence ? {evidence} : {}),
      selectedSeason: {
        id: seasonRow.id,
        name: seasonRow.name,
        leaderboard,
        players,
        completedGames
      }
    };
  }
}
