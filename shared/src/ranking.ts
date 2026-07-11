/**
 * Configurable ranking engine.
 *
 * The formula is intentionally NOT hard-coded: a RankingConfig (stored in the
 * database, editable by admins) declares which metrics feed each category and
 * with what weight. Metrics are normalized min–max across the qualified pool
 * to a 0..100 scale, weighted within their category, then categories are
 * combined using the category weights (default 30/30/30/10).
 */

import type {
  CategoryScore,
  MetricWeight,
  PlayerAggregate,
  PlayerRanking,
  RankingConfig,
} from './types.js';

type MetricExtractor = (a: PlayerAggregate) => number | null;

/** Standard deviation of per-innings scores; lower = more consistent. */
function scoreStdDev(scores: number[]): number | null {
  if (scores.length < 2) return null;
  const mean = scores.reduce((s, v) => s + v, 0) / scores.length;
  const variance = scores.reduce((s, v) => s + (v - mean) ** 2, 0) / scores.length;
  return Math.sqrt(variance);
}

/**
 * Registry of raw metrics the config can reference. Returning null means the
 * metric is undefined for that player (insufficient data) and is skipped.
 */
export const METRIC_EXTRACTORS: Record<string, MetricExtractor> = {
  // batting
  runs: (a) => a.runs,
  battingAverage: (a) => (a.dismissals > 0 ? a.runs / a.dismissals : a.runs > 0 ? a.runs : null),
  strikeRate: (a) => (a.ballsFaced > 0 ? (a.runs / a.ballsFaced) * 100 : null),
  boundaryPct: (a) => (a.ballsFaced > 0 ? ((a.fours + a.sixes) / a.ballsFaced) * 100 : null),
  boundaries: (a) => a.fours + a.sixes,
  consistency: (a) => scoreStdDev(a.inningsScores), // used with invert: true
  runsPerMatch: (a) => (a.matches > 0 ? a.runs / a.matches : null),
  // bowling
  wickets: (a) => a.wickets,
  economy: (a) => (a.ballsBowled > 0 ? (a.runsConceded / a.ballsBowled) * 6 : null),
  bowlingAverage: (a) => (a.wickets > 0 ? a.runsConceded / a.wickets : null),
  bowlingStrikeRate: (a) => (a.wickets > 0 ? a.ballsBowled / a.wickets : null),
  wicketsPerMatch: (a) => (a.matches > 0 ? a.wickets / a.matches : null),
  maidens: (a) => a.maidens,
  // fielding
  catches: (a) => a.catches,
  runOuts: (a) => a.runOuts,
  stumpings: (a) => a.stumpings,
  dismissalsEffected: (a) => a.catches + a.runOuts + a.stumpings,
  fieldingPerMatch: (a) =>
    a.matches > 0 ? (a.catches + a.runOuts + a.stumpings) / a.matches : null,
  // performance / team impact
  winPct: (a) => {
    const games = a.wins + a.losses + a.ties;
    return games > 0 ? (a.wins / games) * 100 : null;
  },
  wins: (a) => a.wins,
  matches: (a) => a.matches,
  allRoundContribution: (a) =>
    a.matches > 0 ? (a.runs + a.wickets * 20 + (a.catches + a.runOuts + a.stumpings) * 8) / a.matches : null,
};

/** Sensible starting configuration; admins can tune weights later without code changes. */
export const DEFAULT_RANKING_CONFIG: RankingConfig = {
  name: 'default',
  categoryWeights: { batting: 30, bowling: 30, performance: 30, fielding: 10 },
  batting: [
    { metric: 'runs', weight: 30 },
    { metric: 'battingAverage', weight: 25 },
    { metric: 'strikeRate', weight: 25 },
    { metric: 'boundaryPct', weight: 10 },
    { metric: 'consistency', weight: 10, invert: true },
  ],
  bowling: [
    { metric: 'wickets', weight: 35 },
    { metric: 'economy', weight: 30, invert: true },
    { metric: 'bowlingAverage', weight: 25, invert: true },
    { metric: 'maidens', weight: 10 },
  ],
  performance: [
    { metric: 'winPct', weight: 40 },
    { metric: 'allRoundContribution', weight: 40 },
    { metric: 'matches', weight: 20 },
  ],
  fielding: [
    { metric: 'catches', weight: 40 },
    { metric: 'runOuts', weight: 30 },
    { metric: 'stumpings', weight: 15 },
    { metric: 'fieldingPerMatch', weight: 15 },
  ],
  qualification: { minBallsFaced: 6, minBallsBowled: 6 },
};

interface MetricRange {
  min: number;
  max: number;
}

function computeRanges(
  aggregates: PlayerAggregate[],
  metrics: MetricWeight[],
): Map<string, MetricRange> {
  const ranges = new Map<string, MetricRange>();
  for (const m of metrics) {
    const extractor = METRIC_EXTRACTORS[m.metric];
    if (!extractor) continue;
    const values = aggregates
      .map(extractor)
      .filter((v): v is number => v != null && Number.isFinite(v));
    if (values.length === 0) continue;
    ranges.set(m.metric, { min: Math.min(...values), max: Math.max(...values) });
  }
  return ranges;
}

function categoryScore(
  aggregate: PlayerAggregate,
  metrics: MetricWeight[],
  ranges: Map<string, MetricRange>,
  qualified: boolean,
): CategoryScore {
  if (!qualified) return { score: null, components: {} };
  const components: Record<string, number> = {};
  let weightedSum = 0;
  let weightTotal = 0;
  for (const m of metrics) {
    const extractor = METRIC_EXTRACTORS[m.metric];
    const range = ranges.get(m.metric);
    if (!extractor || !range) continue;
    const raw = extractor(aggregate);
    if (raw == null || !Number.isFinite(raw)) continue;
    const span = range.max - range.min;
    let normalized: number;
    if (span === 0) {
      // Degenerate range (single qualified value): everyone is equal-best,
      // and inversion must not turn that into a penalty.
      normalized = 100;
    } else {
      normalized = ((raw - range.min) / span) * 100;
      if (m.invert) normalized = 100 - normalized;
    }
    components[m.metric] = +normalized.toFixed(2);
    weightedSum += normalized * m.weight;
    weightTotal += m.weight;
  }
  if (weightTotal === 0) return { score: null, components };
  return { score: +(weightedSum / weightTotal).toFixed(2), components };
}

export function computeRankings(
  aggregates: PlayerAggregate[],
  config: RankingConfig = DEFAULT_RANKING_CONFIG,
): PlayerRanking[] {
  const battingRanges = computeRanges(aggregates, config.batting);
  const bowlingRanges = computeRanges(aggregates, config.bowling);
  const performanceRanges = computeRanges(aggregates, config.performance);
  const fieldingRanges = computeRanges(aggregates, config.fielding);

  const cw = config.categoryWeights;

  const rankings = aggregates.map((a): PlayerRanking => {
    const batting = categoryScore(
      a,
      config.batting,
      battingRanges,
      a.ballsFaced >= config.qualification.minBallsFaced,
    );
    const bowling = categoryScore(
      a,
      config.bowling,
      bowlingRanges,
      a.ballsBowled >= config.qualification.minBallsBowled,
    );
    const performance = categoryScore(a, config.performance, performanceRanges, a.matches > 0);
    const fielding = categoryScore(a, config.fielding, fieldingRanges, a.matches > 0);

    // Combine categories, re-normalizing over the categories the player
    // qualifies for so pure batters/bowlers are not zeroed out.
    const parts: Array<[CategoryScore, number]> = [
      [batting, cw.batting],
      [bowling, cw.bowling],
      [performance, cw.performance],
      [fielding, cw.fielding],
    ];
    let sum = 0;
    let weight = 0;
    for (const [cat, w] of parts) {
      if (cat.score != null) {
        sum += cat.score * w;
        weight += w;
      }
    }
    return {
      playerId: a.playerId,
      overall: weight > 0 ? +(sum / weight).toFixed(2) : 0,
      rank: 0,
      batting,
      bowling,
      performance,
      fielding,
    };
  });

  rankings.sort((a, b) => b.overall - a.overall);
  rankings.forEach((r, i) => (r.rank = i + 1));
  return rankings;
}
