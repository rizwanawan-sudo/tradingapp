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
  | 'ROOF'
  | 'STUMPED'
  | 'HIT_WICKET'
  | 'RETIRED'
  | 'OTHER';

/**
 * Source of a "leg" against the batter. LBW appeals and roof hits both count
 * as legs; they pool into a single warning count (first leg = warning,
 * second leg of either kind = out).
 */
export type LegType = 'LBW' | 'ROOF';

/** Dismissals credited to the bowler in bowling figures. */
export const BOWLER_CREDITED_DISMISSALS: ReadonlySet<DismissalType> = new Set([
  'BOWLED',
  'CAUGHT',
  'LBW',
  'ROOF',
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

  /** Total runs scored off the bat (0 for byes/leg-byes/wides). */
  batterRuns: number;
  /**
   * How the bat runs were scored, for analytics and strike inference:
   * wall hits award fixed runs (1-run wall or 2-run wall) with NO change of
   * ends; `ranRuns` are runs physically run between the wickets (odd = the
   * batters crossed). Boundaries (4/6) leave both at 0.
   * batterRuns = wall value + ranRuns for wall/run scores.
   */
  wallRuns: number;
  ranRuns: number;
  extraType: ExtraType | null;
  /**
   * Total extra runs conceded on the delivery, including automatic
   * penalties. WIDE: 1 + completed runs. NO_BALL: 1 (bat runs go in
   * batterRuns). BYE / LEG_BYE: runs completed.
   */
  extraRuns: number;

  /**
   * Did the batters cross ends on this delivery? The UI infers this from the
   * score type (wall runs never cross; an odd number of ran runs crosses —
   * see buildBatScore) and the scorer can override it via a correction. The
   * stored value is authoritative for replay. End-of-over rotation is
   * applied by the engine on top of this flag, and BOTH are suppressed while
   * the last man stands.
   */
  strikeRotated: boolean;

  wicket: WicketInfo | null;

  /**
   * League leg rule: the first leg against a batter — an LBW appeal or a
   * roof hit — is a warning, not a dismissal. This flag records the warning
   * and `legType` records the source. A roof leg may also carry awarded
   * runs (batterRuns/wallRuns = 2). The second leg of either kind is
   * recorded as a normal wicket (dismissalType 'LBW' or 'ROOF').
   */
  legWarning: boolean;
  legType: LegType | null;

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
  /**
   * League default TRUE: once playersPerSide - 1 wickets fall, the last
   * batter carries on alone and keeps strike no matter what (no rotation on
   * runs or at the end of an over) until all out / overs / target. When
   * false the innings closes at playersPerSide - 1 wickets.
   */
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
  /** Legs recorded against the batter (LBW appeals + roof hits combined). */
  legWarnings: number;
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
  legWarnings: number;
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
