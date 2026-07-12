import { describe, expect, it } from 'vitest';
import {
  bowlerEligibilityForNextOver,
  buildBatScore,
  computeInningsState,
  extrasRotation,
  nextSequence,
  resolveEffectiveEvents,
  validateNextBowler,
} from '../src/scoring.js';
import type { BallEvent, InningsConfig, LegType, WicketInfo } from '../src/types.js';

const CONFIG: InningsConfig = {
  oversPerInnings: 6,
  playersPerSide: 6,
  lastManStands: false,
  battingPowerplayOver: 2,
  bowlingPowerplayOver: 5,
  target: null,
};

// Batting side A1..A6, bowling side B1..B6
const A = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'];
const B = ['B1', 'B2', 'B3', 'B4', 'B5', 'B6'];

let idCounter = 0;

interface BallSpec {
  striker?: string;
  nonStriker?: string;
  bowler?: string;
  runs?: number;
  wall?: number;
  ran?: number;
  extraType?: BallEvent['extraType'];
  extraRuns?: number;
  rotate?: boolean;
  wicket?: WicketInfo | null;
  legWarning?: boolean;
  legType?: LegType | null;
  sequence?: number;
  revision?: number;
  voided?: boolean;
}

function ball(events: BallEvent[], spec: BallSpec = {}): BallEvent {
  const e: BallEvent = {
    id: `e${++idCounter}`,
    inningsId: 'inn1',
    sequence: spec.sequence ?? nextSequence(events),
    revision: spec.revision ?? 0,
    voided: spec.voided ?? false,
    strikerId: spec.striker ?? 'A1',
    nonStrikerId: spec.nonStriker ?? 'A2',
    bowlerId: spec.bowler ?? 'B1',
    batterRuns: spec.runs ?? 0,
    wallRuns: spec.wall ?? 0,
    ranRuns: spec.ran ?? 0,
    extraType: spec.extraType ?? null,
    extraRuns: spec.extraRuns ?? 0,
    strikeRotated: spec.rotate ?? false,
    wicket: spec.wicket ?? null,
    legWarning: spec.legWarning ?? false,
    legType: spec.legType ?? null,
    scorerId: 'scorer1',
    createdAt: new Date(2026, 0, 1, 10, 0, idCounter).toISOString(),
  };
  events.push(e);
  return e;
}

describe('manual strike rotation (league rule: singles never auto-rotate)', () => {
  it('keeps strike on a single when the scorer chooses keep', () => {
    const events: BallEvent[] = [];
    ball(events, { runs: 1, rotate: false });
    const state = computeInningsState(events, CONFIG);
    expect(state.strikerId).toBe('A1');
    expect(state.nonStrikerId).toBe('A2');
    expect(state.totalRuns).toBe(1);
  });

  it('rotates strike on a single only when the scorer chooses rotate', () => {
    const events: BallEvent[] = [];
    ball(events, { runs: 1, rotate: true });
    const state = computeInningsState(events, CONFIG);
    expect(state.strikerId).toBe('A2');
    expect(state.nonStrikerId).toBe('A1');
  });

  it('swaps automatically at the end of an over, compounding with an explicit rotate', () => {
    const events: BallEvent[] = [];
    for (let i = 0; i < 5; i++) ball(events, { runs: 0 });
    ball(events, { runs: 1, rotate: true }); // 6th legal ball: rotate + over-end swap
    const state = computeInningsState(events, CONFIG);
    // rotate puts A2 on strike, over-end swap puts A1 back on strike
    expect(state.strikerId).toBe('A1');
    expect(state.overComplete).toBe(true);
    expect(state.oversDisplay).toBe('1.0');
  });
});

describe('extras', () => {
  it('scores a wide as +1 not faced by the batter, and it does not count as a legal ball', () => {
    const events: BallEvent[] = [];
    ball(events, { extraType: 'WIDE', extraRuns: 1 });
    const state = computeInningsState(events, CONFIG);
    expect(state.totalRuns).toBe(1);
    expect(state.legalBalls).toBe(0);
    expect(state.extras.wides).toBe(1);
    expect(state.batters.find((b) => b.playerId === 'A1')!.ballsFaced).toBe(0);
    expect(state.bowlers[0].runsConceded).toBe(1);
    expect(state.bowlers[0].legalBalls).toBe(0);
  });

  it('supports a no-ball hit for four: 5 runs, 4 to the batter, ball faced but not legal', () => {
    const events: BallEvent[] = [];
    ball(events, { extraType: 'NO_BALL', extraRuns: 1, runs: 4 });
    const state = computeInningsState(events, CONFIG);
    expect(state.totalRuns).toBe(5);
    expect(state.legalBalls).toBe(0);
    const striker = state.batters.find((b) => b.playerId === 'A1')!;
    expect(striker.runs).toBe(4);
    expect(striker.fours).toBe(1);
    expect(striker.ballsFaced).toBe(1);
    expect(state.bowlers[0].runsConceded).toBe(5);
  });

  it('does not charge byes/leg-byes to the bowler but counts a legal ball', () => {
    const events: BallEvent[] = [];
    ball(events, { extraType: 'BYE', extraRuns: 2 });
    ball(events, { extraType: 'LEG_BYE', extraRuns: 1, rotate: true });
    const state = computeInningsState(events, CONFIG);
    expect(state.totalRuns).toBe(3);
    expect(state.legalBalls).toBe(2);
    expect(state.extras.byes).toBe(2);
    expect(state.extras.legByes).toBe(1);
    expect(state.bowlers[0].runsConceded).toBe(0);
    expect(state.strikerId).toBe('A2'); // scorer said batters crossed on the leg bye
  });

  it('allows unlimited wides in one over without ending it', () => {
    const events: BallEvent[] = [];
    for (let i = 0; i < 8; i++) ball(events, { extraType: 'WIDE', extraRuns: 1 });
    const state = computeInningsState(events, CONFIG);
    expect(state.totalRuns).toBe(8);
    expect(state.oversDisplay).toBe('0.0');
    expect(state.overComplete).toBe(false);
    expect(state.currentOverNumber).toBe(1);
  });
});

describe('two-strike leg rule (LBW appeals and roof hits pool together)', () => {
  it('records the first LBW as a warning, not a wicket', () => {
    const events: BallEvent[] = [];
    ball(events, { legWarning: true, legType: 'LBW' });
    const state = computeInningsState(events, CONFIG);
    expect(state.wickets).toBe(0);
    expect(state.batters.find((b) => b.playerId === 'A1')!.legWarnings).toBe(1);
    expect(state.batters.find((b) => b.playerId === 'A1')!.out).toBeNull();
  });

  it('dismisses on the second LBW and credits the bowler', () => {
    const events: BallEvent[] = [];
    ball(events, { legWarning: true, legType: 'LBW' });
    ball(events, {
      wicket: { dismissalType: 'LBW', dismissedPlayerId: 'A1' },
    });
    const state = computeInningsState(events, CONFIG);
    expect(state.wickets).toBe(1);
    const a1 = state.batters.find((b) => b.playerId === 'A1')!;
    expect(a1.legWarnings).toBe(1);
    expect(a1.out?.dismissalType).toBe('LBW');
    expect(state.bowlers[0].wickets).toBe(1);
    expect(state.strikerId).toBeNull(); // new batter required
  });

  it('records a roof leg with 2 runs awarded alongside the warning', () => {
    const events: BallEvent[] = [];
    ball(events, { legWarning: true, legType: 'ROOF', runs: 2, wall: 2 });
    const state = computeInningsState(events, CONFIG);
    expect(state.wickets).toBe(0);
    expect(state.totalRuns).toBe(2);
    const a1 = state.batters.find((b) => b.playerId === 'A1')!;
    expect(a1.legWarnings).toBe(1);
    expect(a1.runs).toBe(2);
    expect(state.strikerId).toBe('A1'); // wall runs never rotate strike
  });

  it('an LBW warning followed by a roof hit is out (legs pool across types)', () => {
    const events: BallEvent[] = [];
    ball(events, { legWarning: true, legType: 'LBW' });
    ball(events, {
      wicket: { dismissalType: 'ROOF', dismissedPlayerId: 'A1' },
    });
    const state = computeInningsState(events, CONFIG);
    expect(state.wickets).toBe(1);
    expect(state.batters.find((b) => b.playerId === 'A1')!.out?.dismissalType).toBe('ROOF');
    expect(state.bowlers[0].wickets).toBe(1); // roof outs credit the bowler like LBW
  });
});

describe('wall scoring & automatic strike inference', () => {
  it('composes score types with the league crossing rules', () => {
    // 1 wall = keep strike
    expect(buildBatScore({ wall: 1, ran: 0 })).toEqual({
      batterRuns: 1, wallRuns: 1, ranRuns: 0, strikeRotated: false,
    });
    // 2 wall = keep strike
    expect(buildBatScore({ wall: 2, ran: 0 })).toEqual({
      batterRuns: 2, wallRuns: 2, ranRuns: 0, strikeRotated: false,
    });
    // 1 wall + 1 run = batters crossed
    expect(buildBatScore({ wall: 1, ran: 1 })).toEqual({
      batterRuns: 2, wallRuns: 1, ranRuns: 1, strikeRotated: true,
    });
    // 2 ran = crossed twice = keep; 3 ran = crossed
    expect(buildBatScore({ wall: 0, ran: 2 }).strikeRotated).toBe(false);
    expect(buildBatScore({ wall: 0, ran: 3 }).strikeRotated).toBe(true);
    // 2 wall + 1 ran = 3 runs WITH a change of ends
    const wallAndRun = buildBatScore({ wall: 2, ran: 1 });
    expect(wallAndRun.batterRuns).toBe(3);
    expect(wallAndRun.strikeRotated).toBe(true);
    // boundaries never cross
    expect(buildBatScore({ wall: 0, ran: 0, boundary: 4 })).toEqual({
      batterRuns: 4, wallRuns: 0, ranRuns: 0, strikeRotated: false,
    });
    // extras crossing follows the same parity rule
    expect(extrasRotation(1)).toBe(true);
    expect(extrasRotation(2)).toBe(false);
  });

  it('replays wall scores through the engine with the inferred rotation', () => {
    const events: BallEvent[] = [];
    const oneWall = buildBatScore({ wall: 1, ran: 0 });
    ball(events, { runs: oneWall.batterRuns, wall: 1, rotate: oneWall.strikeRotated });
    const wallPlusRun = buildBatScore({ wall: 1, ran: 1 });
    ball(events, { runs: wallPlusRun.batterRuns, wall: 1, ran: 1, rotate: wallPlusRun.strikeRotated });
    const state = computeInningsState(events, CONFIG);
    expect(state.totalRuns).toBe(3);
    expect(state.strikerId).toBe('A2'); // kept after 1-wall, crossed on wall+run
  });
});

describe('last man stands', () => {
  /** Five wickets down, A6 is the last man, on strike, mid-over. */
  function lastManScenario(): BallEvent[] {
    const events: BallEvent[] = [];
    const order = ['A1', 'A2', 'A3', 'A4', 'A5'];
    for (let i = 0; i < 5; i++) {
      ball(events, {
        striker: order[i],
        nonStriker: 'A6',
        wicket: { dismissalType: 'BOWLED', dismissedPlayerId: order[i] },
      });
    }
    return events;
  }
  const LEAGUE = { ...CONFIG, lastManStands: true };

  it('puts the survivor on strike when the 5th wicket falls', () => {
    const state = computeInningsState(lastManScenario(), LEAGUE);
    expect(state.inningsComplete).toBe(false);
    expect(state.strikerId).toBe('A6');
    expect(state.nonStrikerId).toBeNull();
  });

  it('keeps the last man on strike through odd runs AND the end of the over', () => {
    const events = lastManScenario();
    // 6th legal ball of the over: a single that would normally cross AND
    // trigger the end-of-over swap — the last man keeps strike through both.
    ball(events, { striker: 'A6', nonStriker: 'A6', runs: 1, ran: 1, rotate: true });
    const state = computeInningsState(events, LEAGUE);
    expect(state.oversDisplay).toBe('1.0');
    expect(state.overComplete).toBe(true);
    expect(state.strikerId).toBe('A6');
    expect(state.nonStrikerId).toBeNull();
    // and he keeps facing in the next over too
    ball(events, { striker: 'A6', nonStriker: 'A6', bowler: 'B2', runs: 3, ran: 3, rotate: true });
    const next = computeInningsState(events, LEAGUE);
    expect(next.strikerId).toBe('A6');
    expect(next.totalRuns).toBe(4);
  });

  it('ends the innings only when the last man is out', () => {
    const events = lastManScenario();
    ball(events, {
      striker: 'A6',
      nonStriker: 'A6',
      wicket: { dismissalType: 'BOWLED', dismissedPlayerId: 'A6' },
    });
    const state = computeInningsState(events, LEAGUE);
    expect(state.wickets).toBe(6);
    expect(state.inningsComplete).toBe(true);
    expect(state.completionReason).toBe('ALL_OUT');
  });

  it('does not double-count a solo batter in the batting card', () => {
    const events = lastManScenario();
    ball(events, { striker: 'A6', nonStriker: 'A6', runs: 2, wall: 2 });
    const state = computeInningsState(events, LEAGUE);
    expect(state.batters.filter((b) => b.playerId === 'A6')).toHaveLength(1);
    expect(state.batters.find((b) => b.playerId === 'A6')!.runs).toBe(2);
  });
});

describe('wickets and innings completion', () => {
  it('does not credit the bowler for a run out, and can dismiss the non-striker', () => {
    const events: BallEvent[] = [];
    ball(events, {
      runs: 1,
      rotate: false,
      wicket: { dismissalType: 'RUN_OUT', dismissedPlayerId: 'A2', fielderId: 'B3' },
    });
    const state = computeInningsState(events, CONFIG);
    expect(state.wickets).toBe(1);
    expect(state.totalRuns).toBe(1);
    expect(state.bowlers[0].wickets).toBe(0);
    expect(state.strikerId).toBe('A1');
    expect(state.nonStrikerId).toBeNull();
  });

  it('closes a 6-a-side innings at 5 wickets by default', () => {
    const events: BallEvent[] = [];
    const order = ['A1', 'A3', 'A4', 'A5', 'A6'];
    for (let i = 0; i < 5; i++) {
      ball(events, {
        striker: order[i],
        nonStriker: 'A2',
        wicket: { dismissalType: 'BOWLED', dismissedPlayerId: order[i] },
      });
    }
    const state = computeInningsState(events, CONFIG);
    expect(state.wickets).toBe(5);
    expect(state.inningsComplete).toBe(true);
    expect(state.completionReason).toBe('ALL_OUT');
  });

  it('lets the last batter carry on when lastManStands is enabled', () => {
    const events: BallEvent[] = [];
    const order = ['A1', 'A3', 'A4', 'A5', 'A6'];
    for (let i = 0; i < 5; i++) {
      ball(events, {
        striker: order[i],
        nonStriker: 'A2',
        wicket: { dismissalType: 'BOWLED', dismissedPlayerId: order[i] },
      });
    }
    const state = computeInningsState(events, { ...CONFIG, lastManStands: true });
    expect(state.inningsComplete).toBe(false);
  });

  it('closes the innings when the overs run out and when the target is reached', () => {
    const bowlerFor = (i: number) => B[Math.floor(i / 6) % B.length];
    const events: BallEvent[] = [];
    for (let i = 0; i < 36; i++) ball(events, { bowler: bowlerFor(i) });
    const state = computeInningsState(events, CONFIG);
    expect(state.inningsComplete).toBe(true);
    expect(state.completionReason).toBe('OVERS');

    const chase: BallEvent[] = [];
    ball(chase, { runs: 6 });
    ball(chase, { runs: 6 });
    const chased = computeInningsState(chase, { ...CONFIG, target: 12 });
    expect(chased.inningsComplete).toBe(true);
    expect(chased.completionReason).toBe('TARGET_REACHED');
    expect(chased.runsRequired).toBe(0);
  });

  it('reports runs required and required rate for the chasing side', () => {
    const events: BallEvent[] = [];
    ball(events, { runs: 4 });
    const state = computeInningsState(events, { ...CONFIG, target: 40 });
    expect(state.runsRequired).toBe(36);
    expect(state.requiredRunRate).toBeCloseTo((36 / 35) * 6, 2);
  });
});

describe('undo and correction (append-only event store)', () => {
  it('undoes the last ball via a voided revision', () => {
    const events: BallEvent[] = [];
    ball(events, { runs: 4 });
    const last = ball(events, { runs: 6 });
    ball(events, { sequence: last.sequence, revision: 1, voided: true });
    const state = computeInningsState(events, CONFIG);
    expect(state.totalRuns).toBe(4);
    expect(state.legalBalls).toBe(1);
    expect(state.deliveries).toHaveLength(1);
  });

  it('edits a previous delivery via a higher revision without touching later balls', () => {
    const events: BallEvent[] = [];
    const first = ball(events, { runs: 1, rotate: false });
    ball(events, { runs: 4, striker: 'A1' });
    // correction: the first ball was actually 2 runs
    ball(events, { sequence: first.sequence, revision: 1, runs: 2 });
    const state = computeInningsState(events, CONFIG);
    expect(state.totalRuns).toBe(6);
    expect(state.batters.find((b) => b.playerId === 'A1')!.runs).toBe(6);
    expect(state.deliveries).toHaveLength(2);
  });

  it('keeps the highest revision when replaying out-of-order sync batches', () => {
    const events: BallEvent[] = [];
    const first = ball(events, { runs: 1 });
    const fix = ball(events, { sequence: first.sequence, revision: 2, runs: 3 });
    const stale = ball(events, { sequence: first.sequence, revision: 1, runs: 2 });
    const shuffled = [stale, first, fix].filter((e) => events.includes(e));
    const effective = resolveEffectiveEvents(shuffled);
    expect(effective).toHaveLength(1);
    expect(effective[0].batterRuns).toBe(3);
  });
});

describe('bowling rules', () => {
  function completedOvers(bowlerSeq: string[]): BallEvent[] {
    const events: BallEvent[] = [];
    for (const bowler of bowlerSeq) {
      for (let i = 0; i < 6; i++) ball(events, { bowler });
    }
    return events;
  }

  it('bans consecutive overs by the same bowler', () => {
    const state = computeInningsState(completedOvers(['B1']), CONFIG);
    const check = validateNextBowler(state, B, 'B1');
    expect(check.ok).toBe(false);
    expect(check.reason).toMatch(/consecutive/i);
    expect(validateNextBowler(state, B, 'B2').ok).toBe(true);
  });

  it('only allows a second over as the final over (injury replacement)', () => {
    // After 3 overs (B1,B2,B3), over 4 is not the final over: B1 may not bowl again
    const state3 = computeInningsState(completedOvers(['B1', 'B2', 'B3']), CONFIG);
    expect(validateNextBowler(state3, B, 'B1').ok).toBe(false);
    // After 5 overs, over 6 IS the final over: B1 may bowl a second over…
    const state5 = computeInningsState(completedOvers(['B1', 'B2', 'B3', 'B4', 'B5']), CONFIG);
    expect(validateNextBowler(state5, B, 'B1').ok).toBe(true);
    // …but B5 bowled over 5, so even in the final over the consecutive rule holds
    expect(validateNextBowler(state5, B, 'B5').ok).toBe(false);
    // and a fresh bowler is always fine
    expect(validateNextBowler(state5, B, 'B6').ok).toBe(true);
  });

  it('never allows a third over', () => {
    const state = computeInningsState(
      completedOvers(['B1', 'B2', 'B3', 'B4', 'B1']),
      CONFIG,
    );
    const elig = bowlerEligibilityForNextOver(state, B);
    expect(elig.find((e) => e.playerId === 'B1')!.eligible).toBe(false);
  });

  it('detects maidens', () => {
    const events: BallEvent[] = [];
    for (let i = 0; i < 6; i++) ball(events, { bowler: 'B1', runs: 0 });
    const state = computeInningsState(events, CONFIG);
    expect(state.bowlers[0].maidens).toBe(1);
  });

  it('a bye does not spoil a maiden but a wide does', () => {
    const withBye: BallEvent[] = [];
    for (let i = 0; i < 5; i++) ball(withBye, { bowler: 'B1' });
    ball(withBye, { bowler: 'B1', extraType: 'BYE', extraRuns: 1 });
    expect(computeInningsState(withBye, CONFIG).bowlers[0].maidens).toBe(1);

    const withWide: BallEvent[] = [];
    ball(withWide, { bowler: 'B1', extraType: 'WIDE', extraRuns: 1 });
    for (let i = 0; i < 6; i++) ball(withWide, { bowler: 'B1' });
    expect(computeInningsState(withWide, CONFIG).bowlers[0].maidens).toBe(0);
  });
});

describe('powerplay tagging', () => {
  it('marks the designated batting and bowling powerplay overs', () => {
    const events: BallEvent[] = [];
    for (let i = 0; i < 12; i++) ball(events, { bowler: i < 6 ? 'B1' : 'B2' });
    const state = computeInningsState(events, CONFIG);
    expect(state.overs[0].isBattingPowerplay).toBe(false);
    expect(state.overs[1].isBattingPowerplay).toBe(true);
    expect(state.overs[1].isBowlingPowerplay).toBe(false);
  });
});
