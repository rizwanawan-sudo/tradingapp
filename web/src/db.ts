/**
 * Offline persistence (IndexedDB via Dexie).
 *
 *  - `matchCache`: the full match bundle downloaded before going to the
 *    ground (teams, players, innings, every synced ball event).
 *  - `outbox`: ordered operations recorded while scoring — ball events,
 *    second-innings creation, match completion. Replayed against the API in
 *    order when connectivity returns. Ball events carry client UUIDs and
 *    (sequence, revision) coordinates, so replay is idempotent.
 */
import Dexie, { type EntityTable } from 'dexie';
import type { BallEvent } from '@cricket/shared';

export interface CachedMatch {
  id: string;
  bundle: MatchBundle;
  cachedAt: string;
}

export interface OutboxOp {
  opId?: number; // auto-increment: preserves recording order
  matchId: string;
  kind: 'event' | 'innings2' | 'complete';
  /** For 'event': the full BallEvent. For 'innings2': { id } client innings id. */
  payload: BallEvent | { id: string } | null;
  inningsId: string | null;
  createdAt: string;
  lastError: string | null;
}

// Shapes of the server match bundle we rely on
export interface BundlePlayer {
  id: string;
  firstName: string;
  lastName: string;
  nickname: string | null;
}
export interface BundleTeam {
  id: string;
  name: string;
  captainId: string;
  captain: BundlePlayer;
  members: Array<{ playerId: string; player: BundlePlayer }>;
}
export interface BundleBall {
  id: string;
  inningsId: string;
  sequence: number;
  revision: number;
  voided: boolean;
  strikerId: string;
  nonStrikerId: string;
  bowlerId: string;
  batterRuns: number;
  wallRuns: number;
  ranRuns: number;
  extraType: string | null;
  extraRuns: number;
  strikeRotated: boolean;
  wicketJson: string | null;
  legWarning: boolean;
  legType: string | null;
  scorerId: string;
  clientCreatedAt: string;
}
export interface BundleInnings {
  id: string;
  number: number;
  battingTeamId: string;
  bowlingTeamId: string;
  target: number | null;
  balls: BundleBall[];
}
export interface MatchBundle {
  id: string;
  seriesId: string;
  number: number;
  status: string;
  oversPerInnings: number;
  playersPerSide: number;
  lastManStands: boolean;
  battingPowerplayOver: number | null;
  bowlingPowerplayOver: number | null;
  teamAId: string;
  teamBId: string;
  teamA: BundleTeam;
  teamB: BundleTeam;
  innings: BundleInnings[];
  series?: { name: string; season?: { name: string; league?: { name: string } } };
}

class CricketDb extends Dexie {
  matchCache!: EntityTable<CachedMatch, 'id'>;
  outbox!: EntityTable<OutboxOp, 'opId'>;

  constructor() {
    super('cricket-league');
    this.version(1).stores({
      matchCache: 'id',
      outbox: '++opId, matchId, inningsId',
    });
  }
}

export const db = new CricketDb();

export function bundleBallToEvent(b: BundleBall): BallEvent {
  return {
    id: b.id,
    inningsId: b.inningsId,
    sequence: b.sequence,
    revision: b.revision,
    voided: b.voided,
    strikerId: b.strikerId,
    nonStrikerId: b.nonStrikerId,
    bowlerId: b.bowlerId,
    batterRuns: b.batterRuns,
    wallRuns: b.wallRuns,
    ranRuns: b.ranRuns,
    extraType: (b.extraType as BallEvent['extraType']) ?? null,
    extraRuns: b.extraRuns,
    strikeRotated: b.strikeRotated,
    wicket: b.wicketJson ? JSON.parse(b.wicketJson) : null,
    legWarning: b.legWarning,
    legType: (b.legType as BallEvent['legType']) ?? null,
    scorerId: b.scorerId,
    createdAt: b.clientCreatedAt,
  };
}
