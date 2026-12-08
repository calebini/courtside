import {RuleViolation} from './errors';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function sessionUuid(value: unknown, label: string) {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new RuleViolation('statkeeper.session.identity', `${label} must be a UUID`);
  }
  return value.toLowerCase();
}

export function normalizeDidNotPlayMembershipIds(input: unknown): string[] {
  if (!Array.isArray(input)) {
    throw new RuleViolation('statkeeper.session.participation', 'DNP declaration must be an identity set');
  }
  const didNotPlayRosterMembershipIds = input.map((id) =>
    sessionUuid(id, 'DNP Roster Membership identity')
  );
  if (new Set(didNotPlayRosterMembershipIds).size !== didNotPlayRosterMembershipIds.length) {
    throw new RuleViolation('statkeeper.session.participation', 'DNP identities must be unique');
  }
  return didNotPlayRosterMembershipIds.sort();
}
