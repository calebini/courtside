import type {PoolClient} from 'pg';
import type {StatkeeperProfileDefinition} from '@/courtside/core/statkeeper-profile';
import type {MemberContribution, MemberPublishedValue, PublishedEvidence} from '@/courtside/services/read-member-evidence';

/** Only the exact immutable revisions reached via the selected published value are eligible.
 * Extract allowlisted fields in SQL. Neither the ledger nor raw clock reasons leave the database. */
export async function loadMemberContributions(
  client: PoolClient, leagueId: string, value: MemberPublishedValue, profile: StatkeeperProfileDefinition
): Promise<PublishedEvidence> {
  const media = (await client.query<NonNullable<PublishedEvidence['media']>>(
    `select m.id as "mediaId", m.provider, m.provider_asset_id as "providerAssetId"
       from statkeeper_publications p
       join statkeeper_capture_sessions s on s.id = p.capture_session_id
       join game_media m on m.id = s.media_id and m.game_id = s.game_id and m.league_id = s.league_id
      where p.publication_id = $1 and s.league_id = $2 and s.profile_version_id = $3`,
    [value.publicationId, leagueId, value.profileVersionId])).rows[0] ?? null;

  const rows = await client.query<Omit<MemberContribution, 'eventLabel' | 'outcomeLabel'> & {
    eventKey: string; outcomeKey: string;
  }>(`select e.id as "eventId", r.occurrence_id as "occurrenceId", r.occurrence_revision_id as "occurrenceRevisionId",
        e.event_key as "eventKey", e.outcome_key as "outcomeKey", c.increment::float8 as increment,
        (body->>'evidence_timestamp_ms')::float8 as "timestampMs",
        case when body->'evidence_window'->>'start_ms' is not null then
          jsonb_build_object('startMs', body->'evidence_window'->'start_ms', 'endMs', body->'evidence_window'->'end_ms')
        end as "window",
        jsonb_build_object('kind', body->'period'->'kind', 'ordinal', body->'period'->'ordinal') as period,
        jsonb_build_object('state', body->'clock_annotation'->'state', 'remainingMs', body->'clock_annotation'->'remaining_ms') as clock
      from player_stat_values v
      join statkeeper_published_contributions link on link.player_stat_value_id = v.id
      join statkeeper_statistical_events e on e.id = link.event_id
      join statkeeper_statistical_event_contributions c on c.event_id = e.id and c.stat_key = v.stat_key
      join statkeeper_occurrence_revisions r on r.occurrence_revision_id = e.occurrence_revision_id
      cross join lateral (select r.canonical_payload::jsonb as body) as payload
     where v.id = $1 and v.publication_id = $2 and v.player_stat_line_id = $3 and v.stat_key = $4
     order by "timestampMs", r.occurrence_id, e.emission_ordinal`,
  [value.valueId, value.publicationId, value.playerStatLineId, value.statKey]);

  const contributions = rows.rows.map(({eventKey, outcomeKey, ...row}) => {
    const event = profile.statisticalEvents.find(e => e.eventKey === eventKey);
    const outcome = event?.outcomes.find(o => o.outcomeKey === outcomeKey);
    if (!event || !outcome) throw new Error('Published event is absent from its pinned profile');
    return {...row, eventLabel: event.label, outcomeLabel: outcome.label};
  });
  return {media, contributions};
}
