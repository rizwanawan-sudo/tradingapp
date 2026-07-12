/**
 * Event-sourced scoring engine.
 *
 * Replays an append-only stream of BallEvent records into a fully derived
 * InningsState. Runs identically on the scoring device (offline) and on the
 * server (authoritative), so both always agree given the same events.
 */

import {
  BOWLER_CREDITED_DISMISSALS,
  type BallEvent,
  type BatterState,
  type BowlerState,
  type EffectiveBall,
  type FallOfWicket,
  type InningsConfig,
  type InningsState,
  type OverSummary,
  deliveryRuns,
  isLegalDelivery,
} from './types.js';

/**
 * Collapse the raw append-only stream into effective deliveries:
 * for each sequence keep only the highest revision, and drop voided ones.
 * Result is ordered by sequence.
 */
export function resolveEffectiveEvents(events: BallEvent[]): BallEvent[] {
  const bySequence = new Map<number, BallEvent>();
  for (const e of events) {
    const cur = bySequence.get(e.sequence);
    if (!cur || e.revision > cur.revision) bySequence.set(e.sequence, e);
  }
  return [...bySequence.values()]
    .filter((e) => !e.voided)
    .sort((a, b) => a.sequence - b.sequence);
}

/** Next sequence number to assign when appending a brand-new delivery. */
export function nextSequence(events: BallEvent[]): number {
  return events.reduce((m, e) => Math.max(m, e.sequence), 0) + 1;
}

/** Latest revision recorded for a sequence (undo/edit target). */
export function latestRevisionFor(events: BallEvent[], sequence: number): BallEvent | null {
  let best: BallEvent | null = null;
  for (const e of events) {
    if (e.sequence === sequence && (!best || e.revision > best.revision)) best = e;
  }
  return best;
}

function oversDisplay(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function computeInningsState(rawEvents: BallEvent[], config: InningsConfig): InningsState {
  const events = resolveEffectiveEvents(rawEvents);

  const batters = new Map<string, BatterState>();
  const bowlers = new Map<string, BowlerState>();
  const overs: OverSummary[] = [];
  const fallOfWickets: FallOfWicket[] = [];
  const deliveries: EffectiveBall[] = [];

  let totalRuns = 0;
  let wickets = 0;
  let legalBalls = 0;
  let wides = 0;
  let noBalls = 0;
  let byes = 0;
  let legByes = 0;

  let strikerId: string | null = null;
  let nonStrikerId: string | null = null;
  let battingOrderCounter = 0;

  const allOutAt = config.lastManStands ? config.playersPerSide : config.playersPerSide - 1;
  const maxLegalBalls = config.oversPerInnings * 6;

  const ensureBatter = (playerId: string): BatterState => {
    let b = batters.get(playerId);
    if (!b) {
      b = {
        playerId,
        runs: 0,
        ballsFaced: 0,
        fours: 0,
        sixes: 0,
        strikeRate: null,
        legWarnings: 0,
        out: null,
        battingOrder: ++battingOrderCounter,
      };
      batters.set(playerId, b);
    }
    return b;
  };

  const ensureBowler = (playerId: string): BowlerState => {
    let b = bowlers.get(playerId);
    if (!b) {
      b = {
        playerId,
        legalBalls: 0,
        oversDisplay: '0.0',
        runsConceded: 0,
        wickets: 0,
        maidens: 0,
        economy: null,
        overNumbers: [],
      };
      bowlers.set(playerId, b);
    }
    return b;
  };

  let inningsComplete = false;
  let completionReason: InningsState['completionReason'] = null;

  for (const e of events) {
    if (inningsComplete) break; // events past completion are ignored defensively

    const legal = isLegalDelivery(e);
    const overNumber = Math.floor(legalBalls / 6) + 1;
    const runsTotal = deliveryRuns(e);

    // Track batting order for both ends as they appear. During the last-man
    // phase events carry the same id at both ends (solo batter).
    const solo = e.nonStrikerId === e.strikerId;
    const striker = ensureBatter(e.strikerId);
    if (!solo) ensureBatter(e.nonStrikerId);
    strikerId = e.strikerId;
    nonStrikerId = solo ? null : e.nonStrikerId;

    const bowler = ensureBowler(e.bowlerId);
    if (!bowler.overNumbers.includes(overNumber)) bowler.overNumbers.push(overNumber);

    // Over bookkeeping
    let over = overs[overs.length - 1];
    if (!over || over.overNumber !== overNumber) {
      over = {
        overNumber,
        bowlerId: e.bowlerId,
        runs: 0,
        wickets: 0,
        isBattingPowerplay: config.battingPowerplayOver === overNumber,
        isBowlingPowerplay: config.bowlingPowerplayOver === overNumber,
        deliveries: [],
        complete: false,
      };
      overs.push(over);
    }

    // Team score
    totalRuns += runsTotal;
    over.runs += runsTotal;

    // Extras
    if (e.extraType === 'WIDE') wides += e.extraRuns;
    else if (e.extraType === 'NO_BALL') noBalls += e.extraRuns;
    else if (e.extraType === 'BYE') byes += e.extraRuns;
    else if (e.extraType === 'LEG_BYE') legByes += e.extraRuns;

    // Batter attribution: wides are not faced; every other delivery is.
    if (e.extraType !== 'WIDE') {
      striker.ballsFaced += 1;
      striker.runs += e.batterRuns;
      if (e.batterRuns === 4) striker.fours += 1;
      if (e.batterRuns === 6) striker.sixes += 1;
    }
    if (e.legWarning) striker.legWarnings += 1;

    // Bowler attribution: byes/leg-byes are not charged to the bowler.
    const chargedToBowler =
      e.extraType === 'BYE' || e.extraType === 'LEG_BYE' ? 0 : runsTotal;
    bowler.runsConceded += chargedToBowler;
    if (legal) {
      legalBalls += 1;
      bowler.legalBalls += 1;
    }

    // Wicket
    if (e.wicket) {
      const outBatter = ensureBatter(e.wicket.dismissedPlayerId);
      outBatter.out = e.wicket;
      wickets += 1;
      over.wickets += 1;
      if (BOWLER_CREDITED_DISMISSALS.has(e.wicket.dismissalType)) bowler.wickets += 1;
      fallOfWickets.push({
        wicketNumber: wickets,
        score: totalRuns,
        playerId: e.wicket.dismissedPlayerId,
        oversAtFall: oversDisplay(legalBalls),
      });
      if (e.wicket.dismissedPlayerId === strikerId) strikerId = null;
      else if (e.wicket.dismissedPlayerId === nonStrikerId) nonStrikerId = null;
    }

    // Last-man phase: the final batter keeps strike no matter what — no
    // crossing on runs and no end-of-over rotation.
    const lastManIn = config.lastManStands && wickets >= config.playersPerSide - 1;

    // Strike rotation: the recorded crossing decision first…
    if (e.strikeRotated && !lastManIn) {
      [strikerId, nonStrikerId] = [nonStrikerId, strikerId];
    }
    // …then automatic end-of-over swap.
    const overCompleted = legal && legalBalls % 6 === 0;
    if (overCompleted) {
      over.complete = true;
      if (!lastManIn) [strikerId, nonStrikerId] = [nonStrikerId, strikerId];
    }
    // When the 5th wicket just fell, the survivor takes (and keeps) strike.
    if (lastManIn) {
      if (!strikerId && nonStrikerId) {
        strikerId = nonStrikerId;
      }
      nonStrikerId = null;
    }

    deliveries.push({
      ...e,
      overNumber,
      ballInOver: legal ? ((legalBalls - 1) % 6) + 1 : (legalBalls % 6) + 1,
      isLegal: legal,
      runsTotal,
    });
    over.deliveries.push(deliveries[deliveries.length - 1]);

    // Completion checks
    if (wickets >= allOutAt) {
      inningsComplete = true;
      completionReason = 'ALL_OUT';
    } else if (legalBalls >= maxLegalBalls) {
      inningsComplete = true;
      completionReason = 'OVERS';
    } else if (config.target != null && totalRuns >= config.target) {
      inningsComplete = true;
      completionReason = 'TARGET_REACHED';
    }
  }

  // Maidens: a completed over of 6 legal balls conceding no runs off bat or
  // bowler-charged extras.
  for (const over of overs) {
    if (!over.complete) continue;
    const conceded = over.deliveries.reduce((sum, d) => {
      const charged = d.extraType === 'BYE' || d.extraType === 'LEG_BYE' ? 0 : d.runsTotal;
      return sum + charged;
    }, 0);
    if (conceded === 0) {
      const b = bowlers.get(over.bowlerId);
      if (b) b.maidens += 1;
    }
  }

  for (const b of batters.values()) {
    b.strikeRate = b.ballsFaced > 0 ? +((b.runs / b.ballsFaced) * 100).toFixed(2) : null;
  }
  for (const b of bowlers.values()) {
    b.oversDisplay = oversDisplay(b.legalBalls);
    b.economy = b.legalBalls > 0 ? +((b.runsConceded / b.legalBalls) * 6).toFixed(2) : null;
  }

  const lastOver = overs[overs.length - 1];
  const overComplete = !lastOver || lastOver.complete;
  const currentOverNumber = Math.floor(legalBalls / 6) + 1;
  const ballsIntoOver = legalBalls % 6;
  const runsRequired =
    config.target != null ? Math.max(0, config.target - totalRuns) : null;
  const ballsLeft = maxLegalBalls - legalBalls;

  return {
    config,
    totalRuns,
    wickets,
    legalBalls,
    oversDisplay: oversDisplay(legalBalls),
    extras: { wides, noBalls, byes, legByes, total: wides + noBalls + byes + legByes },
    batters: [...batters.values()].sort((a, b) => a.battingOrder - b.battingOrder),
    bowlers: [...bowlers.values()],
    overs,
    fallOfWickets,
    strikerId,
    nonStrikerId,
    currentBowlerId: overComplete ? null : lastOver?.bowlerId ?? null,
    currentOverNumber: Math.min(currentOverNumber, config.oversPerInnings),
    ballsRemainingInOver: ballsIntoOver === 0 ? 6 : 6 - ballsIntoOver,
    overComplete,
    inningsComplete,
    completionReason,
    runsRequired,
    requiredRunRate:
      runsRequired != null && ballsLeft > 0 ? +((runsRequired / ballsLeft) * 6).toFixed(2) : null,
    currentRunRate: legalBalls > 0 ? +((totalRuns / legalBalls) * 6).toFixed(2) : null,
    deliveries,
  };
}

// ---------------------------------------------------------------------------
// Score types (league rules: walls + ran runs)
// ---------------------------------------------------------------------------

export interface BatScoreInput {
  /** Wall hit value: 0 (none), 1 (1-run wall) or 2 (2-run wall). */
  wall: 0 | 1 | 2;
  /** Runs physically run between the wickets on top of the wall value. */
  ran: number;
  /** Boundary (4/6) — mutually exclusive with wall/ran. */
  boundary?: 4 | 6 | null;
}

export interface BatScore {
  batterRuns: number;
  wallRuns: number;
  ranRuns: number;
  strikeRotated: boolean;
}

/**
 * Compose a bat score from its type and infer the change of ends:
 * wall runs are awarded without crossing; an odd number of ran runs means
 * the batters crossed; boundaries never cross. So "1 wall" and "2 wall"
 * keep strike, "1 wall + 1 run" crosses, "2 ran" keeps, "3 ran" crosses.
 * (While the last man stands the engine ignores rotation entirely.)
 */
export function buildBatScore(input: BatScoreInput): BatScore {
  if (input.boundary) {
    return { batterRuns: input.boundary, wallRuns: 0, ranRuns: 0, strikeRotated: false };
  }
  const ran = Math.max(0, Math.floor(input.ran));
  return {
    batterRuns: input.wall + ran,
    wallRuns: input.wall,
    ranRuns: ran,
    strikeRotated: ran % 2 === 1,
  };
}

/** Crossing inference for extras (byes, leg-byes, wide runs actually run). */
export function extrasRotation(ranRuns: number): boolean {
  return ranRuns % 2 === 1;
}

// ---------------------------------------------------------------------------
// Bowling eligibility (league rules)
// ---------------------------------------------------------------------------

export interface BowlerEligibility {
  playerId: string;
  eligible: boolean;
  reason: string | null;
}

/**
 * League bowling rules:
 *  - normally every player bowls exactly one over;
 *  - one player may bowl a second over ONLY as an injury replacement, and
 *    that second over must be the FINAL over of the innings;
 *  - no bowler may bowl consecutive overs (which also rules the previous
 *    over's bowler out of a final-over second spell after over N-1).
 */
export function bowlerEligibilityForNextOver(
  state: InningsState,
  bowlingSide: string[],
): BowlerEligibility[] {
  const nextOverNumber = state.overs.filter((o) => o.complete).length + 1;
  const isFinalOver = nextOverNumber === state.config.oversPerInnings;
  const lastCompletedOver = [...state.overs].reverse().find((o) => o.complete) ?? null;

  return bowlingSide.map((playerId) => {
    const oversBowled = state.overs.filter(
      (o) => o.bowlerId === playerId && (o.complete || o.deliveries.length > 0),
    ).length;
    if (lastCompletedOver && lastCompletedOver.bowlerId === playerId) {
      return { playerId, eligible: false, reason: 'Cannot bowl consecutive overs' };
    }
    if (oversBowled >= 2) {
      return { playerId, eligible: false, reason: 'Already bowled maximum two overs' };
    }
    if (oversBowled === 1 && !isFinalOver) {
      return {
        playerId,
        eligible: false,
        reason: 'A second over (injury replacement) is only allowed as the final over',
      };
    }
    return { playerId, eligible: true, reason: null };
  });
}

export function validateNextBowler(
  state: InningsState,
  bowlingSide: string[],
  bowlerId: string,
): { ok: boolean; reason: string | null } {
  const found = bowlerEligibilityForNextOver(state, bowlingSide).find(
    (b) => b.playerId === bowlerId,
  );
  if (!found) return { ok: false, reason: 'Bowler is not in the fielding side' };
  return { ok: found.eligible, reason: found.reason };
}
