/**
 * Core domain types shared between server and client.
 *
 * The single source of truth for match data is the append-only stream of
 * BallEvent records. Nothing downstream (scorecards, statistics, rankings)
 * is ever stored as a manually maintained total — it is always derived by
 * replaying events through the scoring engine.
 */

export type Role = 'ADMIN' | 'SCORER' | 'PLAYER' | 'VIEWER';

export type ExtraType = 'WIDE' | 'NO_BALL' | 'BYE' | 'LEG_BYE';

export type DismissalType =
  | 'BOWLED'
  | 'CAUGHT'
  | 'RUN_OUT'
  | 'LBW'
  | 'STUMPED'
  | 'HIT_WICKET'
  | 'RETIRED'
  | 'OTHER';

/** Dismissals credited to the bowler in bowling figures. */
export const BOWLER_CREDITED_DISMISSALS: ReadonlySet<DismissalType> = new Set([
  'BOWLED',
  'CAUGHT',
  'LBW',
  'STUMPED',
  'HIT_WICKET',
]);

export interface WicketInfo {
  dismissalType: DismissalType;
  /** The batter who is out — usually the striker, but run-outs may take the non-striker. */
  dismissedPlayerId: string;
  /** Catcher / thrower / keeper, when applicable. */
  fielderId?: string | null;
  description?: string | null;
}

/**
 * An immutable ball-by-ball event.
 *
 * Append-only semantics:
 *  - `sequence` is the position of the delivery within the innings (1-based,
 *    assigned at append time, includes illegal deliveries).
 *  - Corrections append a NEW event with the same `sequence` and a higher
 *    `revision`. The highest revision wins.
 *  - Undo appends a new revision with `voided: true`; the sequence is then
 *    ignored during replay (and all later sequences remain valid — an undo
 *    of the *last* ball is the common case, deeper edits are for corrections).
 *  - `id` is a client-generated UUID which makes offline sync idempotent.
 */
export interface BallEvent {
  id: string;
  inningsId: string;
  sequence: number;
  revision: number;
  voided: boolean;

  strikerId: string;
  nonStrikerId: string;
  bowlerId: string;

  /** Runs scored off the bat (0 for byes/leg-byes/wides). */
  batterRuns: number;
  extraType: ExtraType | null;
  /**
   * Total extra runs conceded on the delivery, including automatic
   * penalties. WIDE: 1 + completed runs. NO_BALL: 1 (bat runs go in
   * batterRuns). BYE / LEG_BYE: runs completed.
   */
  extraRuns: number;

  /**
   * Explicit scorer decision: did the batters cross / swap ends as a result
   * of this delivery? Strike is NEVER rotated automatically on runs — this
   * league requires the scorer to choose ("1 run keep strike" vs
   * "1 run rotate strike"). End-of-over rotation IS automatic and applied
   * by the engine on top of this flag.
   */
  strikeRotated: boolean;

  wicket: WicketInfo | null;

  /**
   * League LBW rule: the first LBW against a batter is a warning ("Leg"),
   * not a dismissal. This flag records that warning event. The second LBW
   * is recorded as a normal wicket with dismissalType 'LBW'.
   */
  lbwWarning: boolean;

  scorerId: string;
  /** ISO timestamp captured on the scoring device (works offline). */
  createdAt: string;
}

/** Everything needed to append a new delivery (engine/server assign sequence & revision). */
export type BallEventInput = Omit<BallEvent, 'sequence' | 'revision' | 'voided'>;

/** True when the delivery counts toward the over (not a wide / no-ball). */
export function isLegalDelivery(e: Pick<BallEvent, 'extraType'>): boolean {
  return e.extraType !== 'WIDE' && e.extraType !== 'NO_BALL';
}

/** Total runs added to the team score by a delivery. */
export function deliveryRuns(e: Pick<BallEvent, 'batterRuns' | 'extraRuns'>): number {
  return e.batterRuns + e.extraRuns;
}

// ---------------------------------------------------------------------------
// Innings configuration & derived state
// ---------------------------------------------------------------------------

export interface InningsConfig {
  oversPerInnings: number;      // league default: 6
  playersPerSide: number;       // league default: 6
  /** If false (default) the innings closes when playersPerSide - 1 wickets fall. */
  lastManStands: boolean;
  /** 1-based over designated as the batting powerplay, if any. */
  battingPowerplayOver?: number | null;
  /** 1-based over designated as the bowling powerplay, if any. */
  bowlingPowerplayOver?: number | null;
  /** Runs to win, for the chasing side. */
  target?: number | null;
}

export interface BatterState {
  playerId: string;
  runs: number;
  ballsFaced: number;
  fours: number;
  sixes: number;
  strikeRate: number | null;
  lbwWarnings: number;
  out: WicketInfo | null;
  /** Order in which the batter first appeared at the crease. */
  battingOrder: number;
}

export interface BowlerState {
  playerId: string;
  legalBalls: number;
  oversDisplay: string;       // e.g. "1.3"
  runsConceded: number;
  wickets: number;
  maidens: number;
  economy: number | null;
  /** 1-based over numbers this bowler has bowled (or is bowling). */
  overNumbers: number[];
}

export interface EffectiveBall extends BallEvent {
  overNumber: number;    // 1-based
  ballInOver: number;    // 1-based count of LEGAL balls; illegal balls repeat the upcoming number
  isLegal: boolean;
  runsTotal: number;
}

export interface OverSummary {
  overNumber: number;
  bowlerId: string;
  runs: number;
  wickets: number;
  isBattingPowerplay: boolean;
  isBowlingPowerplay: boolean;
  deliveries: EffectiveBall[];
  complete: boolean;
}

export interface FallOfWicket {
  wicketNumber: number;
  score: number;
  playerId: string;
  oversAtFall: string;
}

export interface InningsState {
  config: InningsConfig;
  totalRuns: number;
  wickets: number;
  legalBalls: number;
  oversDisplay: string;       // "4.3"
  extras: { wides: number; noBalls: number; byes: number; legByes: number; total: number };
  batters: BatterState[];
  bowlers: BowlerState[];
  overs: OverSummary[];
  fallOfWickets: FallOfWicket[];
  /** Current pair; null once dismissed and not yet replaced (UI must pick the new batter). */
  strikerId: string | null;
  nonStrikerId: string | null;
  currentBowlerId: string | null;
  currentOverNumber: number;      // 1-based over in progress (or next over if between overs)
  ballsRemainingInOver: number;
  /** True when a new over is due and a bowler must be chosen. */
  overComplete: boolean;
  inningsComplete: boolean;
  completionReason: 'ALL_OUT' | 'OVERS' | 'TARGET_REACHED' | null;
  runsRequired: number | null;    // chasing side only
  requiredRunRate: number | null;
  currentRunRate: number | null;
  /** Effective (post-undo/edit) deliveries in replay order. */
  deliveries: EffectiveBall[];
}

// ---------------------------------------------------------------------------
// Ranking configuration (weights adjustable at runtime, stored in DB)
// ---------------------------------------------------------------------------

export type RankingScope = 'MATCH' | 'SERIES' | 'SEASON' | 'CAREER';

export interface MetricWeight {
  /** Key into the aggregate metric extractors (see ranking.ts). */
  metric: string;
  weight: number;
  /** true when a LOWER raw value is better (e.g. economy). */
  invert?: boolean;
}

export interface RankingConfig {
  name: string;
  /** Category weights; default 30/30/30/10. They are normalized, so any scale works. */
  categoryWeights: { batting: number; bowling: number; performance: number; fielding: number };
  batting: MetricWeight[];
  bowling: MetricWeight[];
  performance: MetricWeight[];
  fielding: MetricWeight[];
  /** Minimum balls faced / bowled before a player receives a category score. */
  qualification: { minBallsFaced: number; minBallsBowled: number };
}

/** Raw per-player aggregates the ranking engine consumes (derived from ball events). */
export interface PlayerAggregate {
  playerId: string;
  matches: number;
  // batting
  runs: number;
  ballsFaced: number;
  dismissals: number;
  fours: number;
  sixes: number;
  /** Per-innings scores, for consistency metrics. */
  inningsScores: number[];
  notOuts: number;
  // bowling
  ballsBowled: number;
  runsConceded: number;
  wickets: number;
  maidens: number;
  // fielding
  catches: number;
  runOuts: number;
  stumpings: number;
  // performance / team
  wins: number;
  losses: number;
  ties: number;
  lbwWarnings: number;
}

export interface CategoryScore {
  score: number | null;    // 0..100, null when unqualified
  components: Record<string, number>;
}

export interface PlayerRanking {
  playerId: string;
  overall: number;
  rank: number;
  batting: CategoryScore;
  bowling: CategoryScore;
  performance: CategoryScore;
  fielding: CategoryScore;
}
