create table statkeeper_participation_changes (
  command_id uuid primary key references command_receipts(command_id),
  capture_session_id uuid not null references statkeeper_capture_sessions(id),
  working_revision_id uuid not null,
  ledger_version bigint not null check (ledger_version between 2 and 9007199254740991),
  actor_account_id uuid not null references user_accounts(id),
  previous_dnp uuid[] not null,
  replacement_dnp uuid[] not null,
  created_at timestamptz not null default now(),
  unique (capture_session_id, ledger_version),
  check (previous_dnp <> replacement_dnp)
);

create trigger statkeeper_participation_changes_append_only
before update or delete on statkeeper_participation_changes
for each row execute function reject_append_only_mutation();

alter table statkeeper_participation_changes enable row level security;
revoke all on statkeeper_participation_changes from anon, authenticated;

-- Eligibility was checked when the roster was snapshotted. A status-only edit uses that snapshot.
drop trigger statkeeper_event_ledger_participant_eligibility on statkeeper_event_ledger_participants;
create trigger statkeeper_event_ledger_participant_eligibility
before insert or update of capture_session_id, roster_membership_id, player_id, season_id, season_team_id
on statkeeper_event_ledger_participants for each row execute function enforce_statkeeper_event_ledger_participant();
