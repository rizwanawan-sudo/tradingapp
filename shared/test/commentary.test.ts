import { describe, expect, it } from 'vitest';
import { generateCommentary } from '../src/commentary.js';
import { buildBatScore, computeInningsState } from '../src/scoring.js';
import type { BallEvent, InningsConfig } from '../src/types.js';

const CONFIG: InningsConfig = {
  oversPerInnings: 6,
  playersPerSide: 6,
  lastManStands: true,
  battingPowerplayOver: null,
  bowlingPowerplayOver: null,
  target: null,
};

const NAMES: Record<string, string> = {
  A1: 'Imran Khan',
  A2: 'Asif Ali',
  A3: 'Bilal Ahmed',
  B1: 'Liam Smith',
};
const nameOf = (id: string) => NAMES[id] ?? id;

let n = 0;
function ball(events: BallEvent[], partial: Partial<BallEvent>): BallEvent {
  const e: BallEvent = {
    id: `ball-${++n}`,
    inningsId: 'inn',
    sequence: events.length + 1,
    revision: 0,
    voided: false,
    strikerId: 'A1',
    nonStrikerId: 'A2',
    bowlerId: 'B1',
    batterRuns: 0,
    wallRuns: 0,
    ranRuns: 0,
    extraType: null,
    extraRuns: 0,
    strikeRotated: false,
    wicket: null,
    legWarning: false,
    legType: null,
    scorerId: 's',
    createdAt: new Date().toISOString(),
    ...partial,
  };
  events.push(e);
  return e;
}

describe('commentary generator', () => {
  it('is deterministic — same events, same commentary', () => {
    const events: BallEvent[] = [];
    ball(events, { batterRuns: 4 });
    ball(events, { batterRuns: 1, wallRuns: 1 });
    const state = computeInningsState(events, CONFIG);
    const a = generateCommentary(state, nameOf, 'Team Imran');
    const b = generateCommentary(state, nameOf, 'Team Imran');
    expect(a).toEqual(b);
  });

  it('narrates wall scores, boundaries, roof legs and wickets with names', () => {
    const events: BallEvent[] = [];
    ball(events, { ...buildBatScore({ wall: 2, ran: 0 }) });
    ball(events, { ...buildBatScore({ wall: 1, ran: 1 }) });
    ball(events, { batterRuns: 6 });
    ball(events, { legWarning: true, legType: 'ROOF', batterRuns: 2, wallRuns: 2 });
    ball(events, { wicket: { dismissalType: 'ROOF', dismissedPlayerId: 'A1' } });
    const state = computeInningsState(events, CONFIG);
    const lines = generateCommentary(state, nameOf, 'Team Imran');

    const text = lines.map((l) => l.text).join('\n');
    expect(text).toMatch(/two-run wall/i);
    expect(text).toMatch(/scamper one more|1 wall/i);
    expect(text).toMatch(/SIX/);
    expect(text).toMatch(/roof/i);
    expect(text).toMatch(/2 runs awarded/i);
    expect(text).toMatch(/Imran Khan departs/);
    expect(lines.find((l) => l.kind === 'wicket')).toBeTruthy();
    expect(lines.find((l) => l.kind === 'leg')).toBeTruthy();
  });

  it('adds an end-of-over summary after six legal balls', () => {
    const events: BallEvent[] = [];
    for (let i = 0; i < 6; i++) ball(events, { batterRuns: 1, wallRuns: 1 });
    const state = computeInningsState(events, CONFIG);
    const lines = generateCommentary(state, nameOf, 'Team Imran');
    const over = lines.find((l) => l.kind === 'over');
    expect(over).toBeTruthy();
    expect(over!.text).toContain('End of the 1st over');
    expect(over!.text).toContain('6/0');
  });

  it('celebrates team milestones and the end of the innings', () => {
    const events: BallEvent[] = [];
    for (let i = 0; i < 9; i++) ball(events, { batterRuns: 6 });
    const state = computeInningsState(events, { ...CONFIG, target: 54 });
    const lines = generateCommentary(state, nameOf, 'Team Imran');
    expect(lines.find((l) => l.kind === 'milestone')?.text).toContain('brings up the 50');
    const innings = lines.find((l) => l.kind === 'innings');
    expect(innings?.text).toContain('target reached');
  });

  it('mentions wides and no-balls distinctly', () => {
    const events: BallEvent[] = [];
    ball(events, { extraType: 'WIDE', extraRuns: 1 });
    ball(events, { extraType: 'NO_BALL', extraRuns: 1, batterRuns: 4 });
    const state = computeInningsState(events, CONFIG);
    const text = generateCommentary(state, nameOf).map((l) => l.text).join('\n');
    expect(text).toMatch(/wide/i);
    expect(text).toMatch(/NO BALL/);
  });
});
