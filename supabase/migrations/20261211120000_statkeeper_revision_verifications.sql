create table statkeeper_revision_verifications (
  command_id uuid primary key references command_receipts(command_id),
  capture_session_id uuid not null references statkeeper_capture_sessions(id),
  working_revision_id uuid not null,
  ledger_version bigint not null check (ledger_version between 2 and 9007199254740991),
  reviewed_ledger_version bigint not null check (reviewed_ledger_version = ledger_version - 1),
  verified_by_account_id uuid not null references user_accounts(id),
  verified_at timestamptz not null,
  ledger_basis_hash text not null check (ledger_basis_hash ~ '^[0-9a-f]{64}$'),
  projection_hash text not null check (projection_hash ~ '^[0-9a-f]{64}$'),
  projector_identity text not null,
  reconciliation jsonb not null check (jsonb_typeof(reconciliation) = 'array'),
  warnings jsonb not null check (jsonb_typeof(warnings) = 'array'),
  line_expectations jsonb not null check (jsonb_typeof(line_expectations) = 'array'),
  unique (capture_session_id, ledger_version),
  foreign key (capture_session_id, reviewed_ledger_version)
    references statkeeper_coverage_bases(capture_session_id, reviewed_ledger_version)
);

-- Attest the exact immutable revisions, including voids. A replacement has a new ID.
create table statkeeper_verified_occurrences (
  capture_session_id uuid not null,
  ledger_version bigint not null,
  occurrence_revision_id uuid not null,
  primary key (capture_session_id, occurrence_revision_id, ledger_version),
  foreign key (capture_session_id, ledger_version)
    references statkeeper_revision_verifications(capture_session_id, ledger_version),
  foreign key (occurrence_revision_id, capture_session_id)
    references statkeeper_occurrence_revisions(occurrence_revision_id, capture_session_id)
);

create trigger statkeeper_revision_verifications_append_only before update or delete on statkeeper_revision_verifications
for each row execute function reject_append_only_mutation();
create trigger statkeeper_verified_occurrences_append_only before update or delete on statkeeper_verified_occurrences
for each row execute function reject_append_only_mutation();
alter table statkeeper_revision_verifications enable row level security;
alter table statkeeper_verified_occurrences enable row level security;
revoke all on statkeeper_revision_verifications, statkeeper_verified_occurrences from anon, authenticated;
