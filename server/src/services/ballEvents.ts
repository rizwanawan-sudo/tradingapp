import type { BallDelivery } from '@prisma/client';
import type { BallEvent, InningsConfig, WicketInfo } from '@cricket/shared';

/** Map a DB row to the engine's BallEvent shape. */
export function toBallEvent(row: BallDelivery): BallEvent {
  return {
    id: row.id,
    inningsId: row.inningsId,
    sequence: row.sequence,
    revision: row.revision,
    voided: row.voided,
    strikerId: row.strikerId,
    nonStrikerId: row.nonStrikerId,
    bowlerId: row.bowlerId,
    batterRuns: row.batterRuns,
    wallRuns: row.wallRuns,
    ranRuns: row.ranRuns,
    extraType: (row.extraType as BallEvent['extraType']) ?? null,
    extraRuns: row.extraRuns,
    strikeRotated: row.strikeRotated,
    wicket: row.wicketJson ? (JSON.parse(row.wicketJson) as WicketInfo) : null,
    legWarning: row.legWarning,
    legType: (row.legType as BallEvent['legType']) ?? null,
    scorerId: row.scorerId,
    createdAt: row.clientCreatedAt.toISOString(),
  };
}

export function inningsConfigFor(
  match: {
    oversPerInnings: number;
    playersPerSide: number;
    lastManStands: boolean;
    battingPowerplayOver: number | null;
    bowlingPowerplayOver: number | null;
  },
  target: number | null,
): InningsConfig {
  return {
    oversPerInnings: match.oversPerInnings,
    playersPerSide: match.playersPerSide,
    lastManStands: match.lastManStands,
    battingPowerplayOver: match.battingPowerplayOver,
    bowlingPowerplayOver: match.bowlingPowerplayOver,
    target,
  };
}
