-- A source identifies the verified revision behind a set of values. Verification
-- alone never inserts a source or changes ownership of a Game's statistics.
alter table statkeeper_capture_sessions
  add constraint statkeeper_session_game_profile_unique unique (id, game_id, profile_version_id);

create table statkeeper_publication_sources (
  publication_id uuid primary key,
  capture_session_id uuid not null,
  game_id uuid not null,
  profile_version_id uuid not null,
  verified_ledger_version bigint not null,
  unique (capture_session_id, verified_ledger_version),
  unique (publication_id, game_id),
  unique (publication_id, profile_version_id),
  foreign key (capture_session_id, game_id, profile_version_id)
    references statkeeper_capture_sessions (id, game_id, profile_version_id),
  foreign key (capture_session_id, verified_ledger_version)
    references statkeeper_revision_verifications (capture_session_id, ledger_version)
);

create index statkeeper_publication_sources_game_idx on statkeeper_publication_sources (game_id);

-- The constant default classifies old rows without firing the line version trigger.
alter table player_stat_lines
  add column source_kind text not null default 'manual_points',
  add column publication_id uuid,
  drop constraint player_stat_lines_completeness_status_check,
  add constraint player_stat_lines_completeness_status_check
    check (completeness_status in ('partial', 'complete')),
  add constraint player_stat_lines_source_check check (
    (source_kind = 'manual_points' and publication_id is null and completeness_status = 'partial')
    or (source_kind = 'statkeeper' and publication_id is not null and points is null
        and verification_status = 'confirmed')
  ),
  add foreign key (publication_id, game_id)
    references statkeeper_publication_sources (publication_id, game_id);

-- The line points at the current set. Prior sets remain addressable by publication.
create table player_stat_values (
  id uuid primary key,
  player_stat_line_id uuid not null references player_stat_lines(id),
  publication_id uuid not null,
  profile_version_id uuid not null,
  stat_key text not null check (stat_key ~ '^[a-z][a-z0-9_]{0,63}$'),
  recorded_value bigint check (recorded_value between 0 and 9007199254740991),
  coverage_status text not null check (coverage_status in ('complete', 'partial', 'not_recorded')),
  check ((coverage_status = 'not_recorded') = (recorded_value is null)),
  unique (player_stat_line_id, publication_id, stat_key),
  foreign key (publication_id, profile_version_id)
    references statkeeper_publication_sources (publication_id, profile_version_id)
);

create function enforce_player_stat_value_basis()
returns trigger language plpgsql as $$
begin
  if not exists (
    select 1 from player_stat_lines l
    join league_statkeeping_profile_versions p on p.id = new.profile_version_id
    where l.id = new.player_stat_line_id and l.publication_id = new.publication_id
      and p.definition->'projectedStatistics' @> jsonb_build_array(jsonb_build_object('statKey', new.stat_key))
  ) then
    raise exception 'Player Stat Value requires the current line publication and a configured statistic';
  end if;
  return new;
end;
$$;

create trigger player_stat_values_basis before insert on player_stat_values
for each row execute function enforce_player_stat_value_basis();

-- A line and its values are written together. Check the entire set at commit,
-- after the last insert, using visibility from the pinned profile.
create function enforce_player_stat_line_values()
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

create constraint trigger player_stat_lines_value_set after insert or update on player_stat_lines
deferrable initially deferred for each row execute function enforce_player_stat_line_values();

create trigger player_stat_values_append_only before update or delete on player_stat_values
for each row execute function reject_append_only_mutation();
create trigger statkeeper_publication_sources_append_only before update or delete on statkeeper_publication_sources
for each row execute function reject_append_only_mutation();

alter table player_stat_values enable row level security;
alter table statkeeper_publication_sources enable row level security;
revoke all on player_stat_values, statkeeper_publication_sources from anon, authenticated;
