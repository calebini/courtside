-- Each new working revision forks one immutable publication. Both opening and
-- discarding are append-only facts, even when the same play is corrected again.
alter table statkeeper_publications
  add column previous_publication_id uuid,
  add unique (publication_id, capture_session_id),
  add unique (previous_publication_id),
  add foreign key (previous_publication_id, capture_session_id)
    references statkeeper_publications(publication_id, capture_session_id);

create table statkeeper_correction_revisions (
  working_revision_id uuid primary key,
  capture_session_id uuid not null,
  base_publication_id uuid not null,
  command_id uuid not null unique references command_receipts(command_id),
  ledger_version bigint not null check (ledger_version between 2 and 9007199254740991),
  unique (capture_session_id, ledger_version),
  unique (working_revision_id, capture_session_id, base_publication_id),
  unique (working_revision_id, capture_session_id),
  foreign key (base_publication_id, capture_session_id)
    references statkeeper_publications(publication_id, capture_session_id)
);

alter table statkeeper_publications
  add foreign key (working_revision_id, capture_session_id, previous_publication_id)
    references statkeeper_correction_revisions(working_revision_id, capture_session_id, base_publication_id);

create table statkeeper_correction_discards (
  working_revision_id uuid primary key,
  capture_session_id uuid not null,
  command_id uuid not null unique references command_receipts(command_id),
  ledger_version bigint not null check (ledger_version between 2 and 9007199254740991),
  unique (capture_session_id, ledger_version),
  foreign key (working_revision_id, capture_session_id)
    references statkeeper_correction_revisions(working_revision_id, capture_session_id)
);

create trigger statkeeper_correction_revisions_append_only before update or delete on statkeeper_correction_revisions
for each row execute function reject_append_only_mutation();
create trigger statkeeper_correction_discards_append_only before update or delete on statkeeper_correction_discards
for each row execute function reject_append_only_mutation();
alter table statkeeper_correction_revisions enable row level security;
alter table statkeeper_correction_discards enable row level security;
revoke all on statkeeper_correction_revisions, statkeeper_correction_discards from anon, authenticated;

-- The verified set includes voids. Overlay only edits in the current draft. In
-- particular, a discarded play cannot be an assignment, predecessor or later cause.
create view statkeeper_published_occurrences with (security_invoker = true) as
select r.capture_session_id, r.occurrence_id, r.occurrence_revision_id, r.disposition
  from statkeeper_capture_sessions s
  join statkeeper_publication_sources p on p.publication_id = s.latest_publication_id
  join statkeeper_verified_occurrences v on v.capture_session_id = s.id and v.ledger_version = p.verified_ledger_version
  join statkeeper_occurrence_revisions r on r.occurrence_revision_id = v.occurrence_revision_id;

create view statkeeper_current_occurrences with (security_invoker = true) as
select distinct on (r.capture_session_id, r.occurrence_id)
       r.*, coalesce(p.disposition = 'active', false) as published_evidence
  from statkeeper_occurrence_revisions r
  join statkeeper_capture_sessions s on s.id = r.capture_session_id
  left join statkeeper_published_occurrences p on p.capture_session_id = r.capture_session_id
    and p.occurrence_id = r.occurrence_id
 where s.latest_publication_id is null
    or p.occurrence_revision_id = r.occurrence_revision_id
    or (s.working_revision_id <> s.latest_published_revision_id and s.working_revision_id = r.working_revision_id)
 order by r.capture_session_id, r.occurrence_id, r.revision_number desc;

revoke all on statkeeper_published_occurrences, statkeeper_current_occurrences from anon, authenticated;

-- Reuse the precise possession predecessor on the first edit, including the
-- original switch cause, operation and ledger version across repeated publications.
create function statkeeper_possession_basis_id(session_id uuid, revision_id uuid)
returns uuid language sql stable as $$
  select coalesce(
    (select b.id from statkeeper_possession_bases b
      where b.capture_session_id = session_id and b.working_revision_id = revision_id
      order by b.ledger_version desc limit 1),
    (select (p.canonical_ledger::jsonb->'possession'->>'basis_id')::uuid
       from statkeeper_correction_revisions r
       join statkeeper_publications p on p.publication_id = r.base_publication_id
      where r.capture_session_id = session_id and r.working_revision_id = revision_id)
  )
$$;
revoke all on function statkeeper_possession_basis_id(uuid, uuid) from public, anon, authenticated;

create or replace function enforce_statkeeper_possession_basis()
returns trigger
language plpgsql
as $$
declare
  session_record statkeeper_capture_sessions%rowtype;
  latest_basis statkeeper_possession_bases%rowtype;
  current_ledger bigint;
  item jsonb;
  sequence_id uuid;
  team_id uuid;
  start_offset numeric;
  end_offset numeric;
  seen_ids uuid[] := array[]::uuid[];
  closed_end numeric := 0;
  open_start numeric := null;
begin
  select * into strict session_record from statkeeper_capture_sessions
   where id = new.capture_session_id for update;
  select ledger_version into strict current_ledger from statkeeper_event_ledger_heads
   where capture_session_id = new.capture_session_id for update;
  select * into latest_basis from statkeeper_possession_bases
   where capture_session_id = new.capture_session_id
     and id = statkeeper_possession_basis_id(new.capture_session_id, new.working_revision_id);
  if new.operation = 'migration'
     or new.working_revision_id <> session_record.working_revision_id
     or session_record.lifecycle_status not in ('capturing', 'in_review', 'verified')
     or new.ledger_version <> current_ledger
     or new.previous_basis_id is distinct from latest_basis.id
     or new.ledger_version <= coalesce(latest_basis.ledger_version, 0)
     or new.created_at < coalesce(latest_basis.created_at, session_record.created_at) then
    raise exception 'Possession basis must extend the current editable session and ledger';
  end if;
  for item in select value from jsonb_array_elements(new.sequences)
    order by (value->>'startMediaOffsetMs')::numeric,
             (value->>'endMediaOffsetMs')::numeric nulls last, value->>'sequenceId'
  loop
    if jsonb_typeof(item) <> 'object'
       or not (item ?& array['sequenceId', 'possessingSeasonTeamId', 'startMediaOffsetMs',
         'endMediaOffsetMs', 'endingReasonKey', 'transitionKind', 'causingOccurrenceId', 'causingOccurrenceRevisionId'])
       or (select count(*) from jsonb_object_keys(item)) <> 8
       or jsonb_typeof(item->'sequenceId') <> 'string'
       or jsonb_typeof(item->'possessingSeasonTeamId') <> 'string'
       or jsonb_typeof(item->'startMediaOffsetMs') <> 'number'
       or jsonb_typeof(item->'endMediaOffsetMs') not in ('number', 'null')
       or jsonb_typeof(item->'endingReasonKey') not in ('string', 'null')
       or coalesce(item->>'transitionKind', '') not in ('manual', 'automatic') then
      raise exception 'Possession basis sequence has invalid canonical fields';
    end if;
    sequence_id := (item->>'sequenceId')::uuid;
    team_id := (item->>'possessingSeasonTeamId')::uuid;
    start_offset := (item->>'startMediaOffsetMs')::numeric;
    end_offset := (item->>'endMediaOffsetMs')::numeric;
    if sequence_id = any(seen_ids)
       or team_id not in (session_record.home_season_team_id, session_record.away_season_team_id)
       or start_offset not between 0 and 9007199254740991 or trunc(start_offset) <> start_offset
       or (end_offset is not null and (end_offset < start_offset
         or end_offset > 9007199254740991 or trunc(end_offset) <> end_offset))
       or (item->>'endingReasonKey' is not null and item->>'endingReasonKey' !~ '^[a-z][a-z0-9_]{0,63}$')
       or (end_offset is null and item->>'endingReasonKey' is not null) then
      raise exception 'Possession basis sequence identity, team, or interval is invalid';
    end if;
    seen_ids := array_append(seen_ids, sequence_id);
    if end_offset is null then
      if open_start is not null or start_offset < closed_end then
        raise exception 'Possession basis permits at most one nonoverlapping open sequence';
      end if;
      open_start := start_offset;
    else
      if start_offset < closed_end or (open_start is not null and end_offset > open_start) then
        raise exception 'Possession basis intervals must not overlap';
      end if;
      closed_end := end_offset;
    end if;
    if item->>'transitionKind' = 'manual' then
      if item->'causingOccurrenceId' <> 'null'::jsonb or item->'causingOccurrenceRevisionId' <> 'null'::jsonb then
        raise exception 'Manual possession transition cannot claim an automatic cause';
      end if;
    elsif not exists (
      select 1 from statkeeper_occurrence_revisions occurrence
       where occurrence.capture_session_id = new.capture_session_id
         and occurrence.occurrence_revision_id = (item->>'causingOccurrenceRevisionId')::uuid
         and occurrence.occurrence_id = (item->>'causingOccurrenceId')::uuid
         and occurrence.disposition = 'active'
         and occurrence.accepted_ledger_version <= new.ledger_version
    ) then
      raise exception 'Automatic possession transition requires its active causing occurrence';
    end if;
  end loop;
  return new;
end;
$$;

create or replace function enforce_statkeeper_occurrence_revision()
returns trigger
language plpgsql
as $$
declare
  head_record statkeeper_event_ledger_heads%rowtype;
  session_record statkeeper_capture_sessions%rowtype;
  previous_record statkeeper_occurrence_revisions%rowtype;
  payload jsonb;
begin
  select * into strict head_record from statkeeper_event_ledger_heads
   where capture_session_id = new.capture_session_id;
  select * into strict session_record from statkeeper_capture_sessions
   where id = new.capture_session_id;
  if new.game_id <> head_record.game_id
     or new.profile_version_id <> head_record.profile_version_id
     or new.media_id <> head_record.media_id
     or new.accepted_ledger_version <> head_record.ledger_version then
    raise exception 'Occurrence revision must match its current Statkeeper ledger head';
  end if;

  -- Revision numbers are never reused, including numbers in discarded drafts.
  -- The predecessor is the visible revision, which may have a lower number.
  if new.revision_number > 1 then
    select * into strict previous_record from statkeeper_occurrence_revisions
     where occurrence_revision_id = new.previous_occurrence_revision_id
       and capture_session_id = new.capture_session_id;
    if previous_record.occurrence_id <> new.occurrence_id
       or new.revision_number <> (select max(r.revision_number) + 1 from statkeeper_occurrence_revisions r
         where r.capture_session_id = new.capture_session_id and r.occurrence_id = new.occurrence_id)
       or not exists (select 1 from statkeeper_current_occurrences r
         where r.capture_session_id = new.capture_session_id and r.occurrence_id = new.occurrence_id
           and r.occurrence_revision_id = new.previous_occurrence_revision_id) then
      raise exception 'Occurrence revision must extend the latest immutable revision';
    end if;
    if new.disposition = 'void' and new.correction_reason is null and exists (
      select 1 from statkeeper_published_occurrences p where p.capture_session_id = new.capture_session_id
        and p.occurrence_id = new.occurrence_id and p.disposition = 'active'
    ) then
      raise exception 'Voiding published evidence requires a reason';
    end if;
  end if;

  payload := new.canonical_payload::jsonb;
  if payload ->> 'format' <> 'courtside.statkeeper.occurrence-ledger/v1'
     or (payload ->> 'capture_session_id')::uuid <> new.capture_session_id
     or (payload ->> 'game_id')::uuid <> new.game_id
     or (payload ->> 'profile_version_id')::uuid <> new.profile_version_id
     or (payload ->> 'media_id')::uuid <> new.media_id
     or (payload ->> 'occurrence_id')::uuid <> new.occurrence_id
     or (payload ->> 'occurrence_revision_id')::uuid <> new.occurrence_revision_id
     or (payload ->> 'revision_number')::integer <> new.revision_number
     or payload ->> 'source' <> new.source
     or payload ->> 'verification_state' <> new.verification_state
     or payload ->> 'disposition' <> new.disposition
     or (payload ->> 'recorded_by_account_id')::uuid <> new.recorded_by_account_id
     or jsonb_typeof(payload -> 'events') <> 'array'
     or (new.disposition = 'active' and jsonb_array_length(payload -> 'events') = 0)
     or (new.disposition = 'void' and jsonb_array_length(payload -> 'events') <> 0) then
    raise exception 'Canonical occurrence payload does not match its durable envelope';
  end if;
  if new.revision_number = 1 then
    if payload ? 'previous_occurrence_revision_id' or payload ? 'correction_reason' then
      raise exception 'Initial occurrence cannot claim correction lineage';
    end if;
  elsif (payload ->> 'previous_occurrence_revision_id')::uuid <> new.previous_occurrence_revision_id
     or payload -> 'correction_reason' is distinct from coalesce(to_jsonb(new.correction_reason), 'null'::jsonb) then
    raise exception 'Occurrence correction payload must preserve predecessor and reason';
  end if;
  if new.capture_action_key is null then
    if payload ? 'capture_action_key' then raise exception 'Internal occurrence cannot claim a Capture Action'; end if;
  elsif payload ->> 'capture_action_key' <> new.capture_action_key
     or new.working_revision_id <> session_record.working_revision_id then
    raise exception 'Capture occurrence must match its action and working revision';
  end if;
  return new;
end;
$$;

create or replace function enforce_player_stat_line_values()
returns trigger language plpgsql as $$
declare
  expected_count integer;
  actual_count integer;
  visible_complete boolean;
begin
  if tg_op = 'UPDATE' and old.source_kind = 'statkeeper' then
    if new.publication_id is null or new.publication_id = old.publication_id then
      raise exception 'A Statkeeper line requires a replacement publication';
    end if;
  end if;
  if new.source_kind = 'manual_points' then
    return new;
  end if;

  -- An earlier appearance can be withdrawn. Preserve its identity/history
  -- without creating a line for a new DNP or carrying any values forward.
  if tg_op = 'UPDATE' and old.source_kind = 'statkeeper' and new.completeness_status = 'partial'
     and exists (
       select 1 from statkeeper_publications p
       where p.publication_id = new.publication_id and p.previous_publication_id = old.publication_id
         and p.canonical_ledger::jsonb->'participation' @> jsonb_build_array(jsonb_build_object(
           'player_id', new.player_id, 'roster_membership_id', new.roster_membership_id, 'status', 'did_not_play'))
     ) and not exists (
       select 1 from player_stat_values where player_stat_line_id = new.id and publication_id = new.publication_id
     ) then
    return new;
  end if;

  select count(*), count(v.id),
         bool_and(v.coverage_status = 'complete' or not (
           (stat->>'showOnBoxScore')::boolean or (stat->>'showOnMemberGameLog')::boolean
         ))
    into expected_count, actual_count, visible_complete
    from statkeeper_publication_sources source
    join league_statkeeping_profile_versions profile on profile.id = source.profile_version_id
    join statkeeper_event_ledger_participants participant
      on participant.capture_session_id = source.capture_session_id
     and participant.roster_membership_id = new.roster_membership_id
     and participant.participation_status = 'appeared'
    cross join lateral jsonb_array_elements(profile.definition->'projectedStatistics') stat
    left join player_stat_values v on v.player_stat_line_id = new.id
      and v.publication_id = new.publication_id and v.stat_key = stat->>'statKey'
   where source.publication_id = new.publication_id;

  if expected_count = 0 or actual_count <> expected_count
     or (new.completeness_status = 'complete') is distinct from visible_complete then
    raise exception 'Statkeeper line requires an appeared player, all profile values and matching completeness';
  end if;
  return new;
end;
$$;

create or replace function enforce_player_stat_value_basis()
returns trigger language plpgsql as $$
begin
  if not exists (
    select 1 from player_stat_lines l
    join league_statkeeping_profile_versions p on p.id = new.profile_version_id
    where l.id = new.player_stat_line_id and l.publication_id = new.publication_id
      and not exists (select 1 from statkeeper_publications pub
        join command_receipts receipt on receipt.command_id = pub.command_id
        where pub.publication_id = new.publication_id)
      and p.definition->'projectedStatistics' @> jsonb_build_array(jsonb_build_object('statKey', new.stat_key))
  ) then
    raise exception 'Player Stat Value requires the current line publication and a configured statistic';
  end if;
  return new;
end;
$$;
