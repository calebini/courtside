import type {PlayerStatVerification} from '@/courtside/core/player-stat-line';
import type {StatkeeperPeriod, StatkeeperEvidenceWindow} from '@/courtside/core/statkeeper-event-ledger';
import type {LocalizedStatkeeperLabel, StatkeeperProfileDefinition} from '@/courtside/core/statkeeper-profile';
import type {StatkeeperProjectedValue} from '@/courtside/core/statkeeper-projection';

export interface MemberEvidenceSelection {
  surface: 'box' | 'log';
  gameId: string;
  playerId: string;
  playerStatLineId: string;
  statKey: string;
  expectedPublicationId: string | null;
}

export interface MemberPublishedValue {
  playerStatLineId: string;
  valueId: string;
  publicationId: string;
  profileVersionId: string;
  statKey: string;
  shortLabel: LocalizedStatkeeperLabel;
  fullLabel: LocalizedStatkeeperLabel;
  recordedValue: number | null;
  coverageStatus: StatkeeperProjectedValue['coverageStatus'];
  verificationStatus: 'confirmed';
}

export interface MemberContribution {
  eventId: string;
  occurrenceId: string;
  occurrenceRevisionId: string;
  increment: number;
  timestampMs: number;
  window: StatkeeperEvidenceWindow | null;
  period: StatkeeperPeriod;
  clock: {state: 'exact' | 'estimated' | 'unavailable'; remainingMs: number | null};
  eventLabel: LocalizedStatkeeperLabel;
  outcomeLabel: LocalizedStatkeeperLabel;
}

export interface PublishedEvidence {
  media: {mediaId: string; provider: string; providerAssetId: string} | null;
  contributions: MemberContribution[];
}

interface MemberLine {
  gameId: string;
  playerId: string;
  playerStatLineId: string;
  verificationStatus: PlayerStatVerification;
  publicationId: string | null;
  manualPoints: number | null;
  box: MemberPublishedValue[];
  log: MemberPublishedValue[];
}

export type MemberEvidence =
  | {status: 'inaccessible' | 'stale'}
  | {status: 'manual'; gameId: string; playerId: string; playerStatLineId: string;
     statKey: 'points'; recordedValue: number; verificationStatus: PlayerStatVerification}
  | ({status: 'published'; gameId: string; playerId: string} & MemberPublishedValue & PublishedEvidence);

/** The caller supplies only an eligible line from the admitted season and its snapshot-bound reader.
 * Resolve visibility before comparing publication IDs, including on direct links. */
export async function readPublishedValueEvidence(
  selection: MemberEvidenceSelection,
  line: MemberLine | undefined,
  readContributions: (value: MemberPublishedValue) => Promise<PublishedEvidence>
): Promise<MemberEvidence> {
  const {gameId, playerId, playerStatLineId, statKey, surface, expectedPublicationId} = selection;
  if (!line || line.gameId !== gameId || line.playerId !== playerId || line.playerStatLineId !== playerStatLineId
    || (surface !== 'box' && surface !== 'log')) return {status: 'inaccessible'};
  if (line.publicationId === null) {
    if (statKey !== 'points' || line.manualPoints === null) return {status: 'inaccessible'};
    if (expectedPublicationId !== null) return {status: 'stale'};
    return {status: 'manual', gameId, playerId, playerStatLineId, statKey, recordedValue: line.manualPoints,
      verificationStatus: line.verificationStatus};
  }
  const value = line[surface].find(v => v.statKey === statKey && v.publicationId === line.publicationId);
  if (!value) return {status: 'inaccessible'};
  if (expectedPublicationId !== null && expectedPublicationId !== line.publicationId) return {status: 'stale'};
  return {status: 'published', gameId, playerId, ...value, ...await readContributions(value)};
}

/** One profile may expose a statistic in either table, both, or neither. Keep the two
 * projections separate even though the tables are rendered on the same member page. */
export function projectMemberLine(
  line: Omit<MemberLine, 'box' | 'log'>,
  profile: {id: string; definition: StatkeeperProfileDefinition} | null,
  values: readonly Pick<MemberPublishedValue, 'statKey' | 'valueId' | 'recordedValue' | 'coverageStatus'>[]
) {
  const projected: MemberLine = {...line, box: [], log: []};
  let points: MemberPublishedValue | null = null;
  if (line.publicationId && profile) {
    const byKey = new Map(values.map(value => [value.statKey, value]));
    for (const stat of profile.definition.projectedStatistics) {
      if (!stat.showOnBoxScore && !stat.showOnMemberGameLog) continue;
      const value = byKey.get(stat.statKey);
      if (!value) throw new Error('Missing published statistic');
      const published: MemberPublishedValue = {
        ...value, playerStatLineId: line.playerStatLineId, publicationId: line.publicationId,
        profileVersionId: profile.id, fullLabel: stat.fullLabel, shortLabel: stat.shortLabel,
        verificationStatus: 'confirmed'
      };
      if (stat.showOnBoxScore) projected.box.push(published);
      if (stat.showOnMemberGameLog) projected.log.push(published);
      if (stat.semanticRole === 'player_points') points = published;
    }
  }
  return {...projected, points};
}
