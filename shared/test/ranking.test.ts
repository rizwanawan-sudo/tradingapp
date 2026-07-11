import { describe, expect, it } from 'vitest';
import { DEFAULT_RANKING_CONFIG, computeRankings } from '../src/ranking.js';
import type { PlayerAggregate, RankingConfig } from '../src/types.js';

function aggregate(partial: Partial<PlayerAggregate> & { playerId: string }): PlayerAggregate {
  return {
    matches: 5,
    runs: 0,
    ballsFaced: 0,
    dismissals: 0,
    fours: 0,
    sixes: 0,
    inningsScores: [],
    notOuts: 0,
    ballsBowled: 0,
    runsConceded: 0,
    wickets: 0,
    maidens: 0,
    catches: 0,
    runOuts: 0,
    stumpings: 0,
    wins: 0,
    losses: 0,
    ties: 0,
    lbwWarnings: 0,
    ...partial,
  };
}

describe('configurable ranking engine', () => {
  const batter = aggregate({
    playerId: 'batter',
    runs: 200,
    ballsFaced: 120,
    dismissals: 4,
    fours: 20,
    sixes: 8,
    inningsScores: [40, 38, 42, 41, 39],
    wins: 4,
    losses: 1,
  });
  const bowler = aggregate({
    playerId: 'bowler',
    runs: 30,
    ballsFaced: 40,
    dismissals: 5,
    inningsScores: [5, 8, 6, 4, 7],
    ballsBowled: 30,
    runsConceded: 90,
    wickets: 10,
    maidens: 1,
    wins: 2,
    losses: 3,
    catches: 3,
  });
  const newcomer = aggregate({ playerId: 'newcomer', matches: 1, ballsFaced: 2, runs: 3 });

  it('ranks the stronger all-round record first and assigns dense ranks', () => {
    const rankings = computeRankings([batter, bowler, newcomer]);
    expect(rankings).toHaveLength(3);
    expect(rankings[0].rank).toBe(1);
    expect(rankings[1].rank).toBe(2);
    expect(rankings[0].overall).toBeGreaterThanOrEqual(rankings[1].overall);
  });

  it('withholds category scores below the qualification threshold', () => {
    const rankings = computeRankings([batter, bowler, newcomer]);
    const nc = rankings.find((r) => r.playerId === 'newcomer')!;
    expect(nc.batting.score).toBeNull(); // only 2 balls faced, min is 6
    expect(nc.bowling.score).toBeNull();
    const bat = rankings.find((r) => r.playerId === 'batter')!;
    expect(bat.batting.score).not.toBeNull();
    expect(bat.bowling.score).toBeNull(); // batter never bowled
  });

  it('responds to weight changes without code changes (the whole point)', () => {
    const bowlingHeavy: RankingConfig = {
      ...DEFAULT_RANKING_CONFIG,
      categoryWeights: { batting: 5, bowling: 85, performance: 5, fielding: 5 },
    };
    const rankings = computeRankings([batter, bowler], bowlingHeavy);
    expect(rankings[0].playerId).toBe('bowler');
  });

  it('treats inverted metrics correctly (lower economy scores higher)', () => {
    const economical = aggregate({
      playerId: 'economical',
      ballsBowled: 30,
      runsConceded: 60,
      wickets: 5,
    });
    const expensive = aggregate({
      playerId: 'expensive',
      ballsBowled: 30,
      runsConceded: 150,
      wickets: 5,
    });
    const config: RankingConfig = {
      ...DEFAULT_RANKING_CONFIG,
      bowling: [{ metric: 'economy', weight: 100, invert: true }],
    };
    const rankings = computeRankings([economical, expensive], config);
    const eco = rankings.find((r) => r.playerId === 'economical')!;
    const exp = rankings.find((r) => r.playerId === 'expensive')!;
    expect(eco.bowling.score!).toBeGreaterThan(exp.bowling.score!);
  });

  it('keeps component breakdowns for transparency', () => {
    const rankings = computeRankings([batter, bowler]);
    const bat = rankings.find((r) => r.playerId === 'batter')!;
    expect(Object.keys(bat.batting.components)).toContain('runs');
    expect(Object.keys(bat.batting.components)).toContain('strikeRate');
  });
});
