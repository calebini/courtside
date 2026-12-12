-- Older sessions predate an explicit copy of the completed Game's eligibility anchor.
alter table statkeeper_capture_sessions add column eligibility_at timestamptz;
update statkeeper_capture_sessions s set eligibility_at = g.competition_eligibility_at
  from games g where g.id = s.game_id;
alter table statkeeper_capture_sessions alter column eligibility_at set not null;

create function pin_statkeeper_eligibility() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    select competition_eligibility_at into strict new.eligibility_at from games where id = new.game_id;
  elsif old.eligibility_at is distinct from new.eligibility_at then
    raise exception 'Capture eligibility anchor is immutable';
  end if;
  return new;
end;
$$;
create trigger statkeeper_session_eligibility before insert or update on statkeeper_capture_sessions
for each row execute function pin_statkeeper_eligibility();

alter table statkeeper_publication_sources add unique (publication_id, capture_session_id);
create table statkeeper_publications (
  publication_id uuid primary key,
  capture_session_id uuid not null,
  working_revision_id uuid not null,
  command_id uuid not null unique references command_receipts(command_id) deferrable initially deferred,
  published_by_account_id uuid not null references user_accounts(id),
  published_at timestamptz not null,
  canonical_ledger text not null,
  canonical_projection text not null,
  discrepancy_accepted boolean not null,
  discrepancy_reason text,
  check (discrepancy_accepted = (discrepancy_reason is not null)),
  check (btrim(discrepancy_reason) <> ''),
  unique (publication_id, capture_session_id, working_revision_id),
  foreign key (publication_id, capture_session_id)
    references statkeeper_publication_sources(publication_id, capture_session_id)
);
alter table statkeeper_capture_sessions
  add column latest_publication_id uuid,
  add column latest_published_revision_id uuid,
  add check ((latest_publication_id is null) = (latest_published_revision_id is null)),
  add foreign key (latest_publication_id, id, latest_published_revision_id)
    references statkeeper_publications(publication_id, capture_session_id, working_revision_id);

-- The source identifies the immutable verification, including both hashes and projector.
create function enforce_statkeeper_publication_snapshot() returns trigger language plpgsql as $$
begin
  if not exists (
    select 1 from statkeeper_publication_sources s
    join statkeeper_revision_verifications v on v.capture_session_id = s.capture_session_id
      and v.ledger_version = s.verified_ledger_version
    where s.publication_id = new.publication_id and v.working_revision_id = new.working_revision_id
      and v.ledger_basis_hash = encode(sha256(convert_to(new.canonical_ledger, 'UTF8')), 'hex')
      and v.projection_hash = encode(sha256(convert_to(new.canonical_projection, 'UTF8')), 'hex')
      and v.projector_identity = new.canonical_projection::jsonb->>'projector_identity'
      and new.discrepancy_accepted = (new.canonical_projection::jsonb->>'discrepancy_acceptance_required')::boolean
  ) then
    raise exception 'Publication snapshot must match the verified revision';
  end if;
  return new;
end;
$$;
create trigger statkeeper_publication_snapshot before insert on statkeeper_publications
for each row execute function enforce_statkeeper_publication_snapshot();

-- Value and event IDs resolve immutable publication, occurrence, revision and increment.
create table statkeeper_published_contributions (
  player_stat_value_id uuid not null references player_stat_values(id),
  event_id uuid not null references statkeeper_statistical_events(id),
  primary key (player_stat_value_id, event_id)
);
create function enforce_statkeeper_published_contribution() returns trigger language plpgsql as $$
begin
  if not exists (
    select 1 from player_stat_values v
    join player_stat_lines l on l.id = v.player_stat_line_id
    join statkeeper_publications p on p.publication_id = v.publication_id
    join statkeeper_publication_sources s on s.publication_id = p.publication_id
    join statkeeper_statistical_events e on e.capture_session_id = s.capture_session_id
    join statkeeper_verified_occurrences o on o.capture_session_id = s.capture_session_id
      and o.ledger_version = s.verified_ledger_version and o.occurrence_revision_id = e.occurrence_revision_id
    join statkeeper_statistical_event_assignments a on a.event_id = e.id and a.player_id = l.player_id
    join statkeeper_statistical_event_contributions c on c.event_id = e.id and c.stat_key = v.stat_key
    where v.id = new.player_stat_value_id and e.id = new.event_id
      and not exists (select 1 from command_receipts receipt where receipt.command_id = p.command_id)
  ) then
    raise exception 'Published contribution does not match the verified player statistic';
  end if;
  return new;
end;
$$;
create trigger statkeeper_published_contribution_basis before insert on statkeeper_published_contributions
for each row execute function enforce_statkeeper_published_contribution();
create trigger statkeeper_publications_append_only before update or delete on statkeeper_publications
for each row execute function reject_append_only_mutation();
create trigger statkeeper_published_contributions_append_only before update or delete on statkeeper_published_contributions
for each row execute function reject_append_only_mutation();
alter table statkeeper_publications enable row level security;
alter table statkeeper_published_contributions enable row level security;
revoke all on statkeeper_publications, statkeeper_published_contributions from anon, authenticated;
