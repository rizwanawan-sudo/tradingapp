/**
 * Builds PlayerAggregate records (the ranking/leaderboard input) by replaying
 * ball events for every match in scope. Nothing here reads a stored total.
 */
import type { PlayerAggregate } from '@cricket/shared';
import { prisma } from '../db.js';
import { computeMatchState } from './matchState.js';

export interface AggregateScope {
  matchIds?: string[];
  seriesId?: string;
  seasonId?: string;
  leagueId?: string;
}

function emptyAggregate(playerId: string): PlayerAggregate {
  return {
    playerId,
    matches: 0,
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
    legWarnings: 0,
  };
}

async function matchIdsForScope(scope: AggregateScope): Promise<string[]> {
  if (scope.matchIds) return scope.matchIds;
  const where = scope.seriesId
    ? { seriesId: scope.seriesId }
    : scope.seasonId
      ? { series: { seasonId: scope.seasonId } }
      : scope.leagueId
        ? { series: { season: { leagueId: scope.leagueId } } }
        : {};
  const matches = await prisma.match.findMany({
    where: { ...where, status: { in: ['LIVE', 'COMPLETED'] } },
    select: { id: true },
  });
  return matches.map((m) => m.id);
}

/**
 * Legacy seasons (imported from the pre-app spreadsheets) have no ball
 * events — their aggregate rows merge directly into the totals so career
 * statistics and rankings span the club's whole history.
 */
async function legacyStatsForScope(scope: AggregateScope) {
  if (scope.matchIds || scope.seriesId) return []; // legacy data has no per-match/series grain
  const where = scope.seasonId
    ? { seasonId: scope.seasonId }
    : scope.leagueId
      ? { season: { leagueId: scope.leagueId } }
      : {};
  return prisma.legacySeasonStat.findMany({ where });
}

export async function buildAggregates(scope: AggregateScope): Promise<PlayerAggregate[]> {
  const matchIds = await matchIdsForScope(scope);
  const aggregates = new Map<string, PlayerAggregate>();
  const get = (playerId: string) => {
    let a = aggregates.get(playerId);
    if (!a) {
      a = emptyAggregate(playerId);
      aggregates.set(playerId, a);
    }
    return a;
  };

  for (const matchId of matchIds) {
    const state = await computeMatchState(matchId);
    const participants = new Set<string>();
    const teamOf = new Map<string, string>();

    for (const inn of state.innings) {
      for (const batter of inn.state.batters) {
        participants.add(batter.playerId);
        teamOf.set(batter.playerId, inn.battingTeamId);
        const a = get(batter.playerId);
        a.runs += batter.runs;
        a.ballsFaced += batter.ballsFaced;
        a.fours += batter.fours;
        a.sixes += batter.sixes;
        a.legWarnings += batter.legWarnings;
        if (batter.ballsFaced > 0 || batter.out) a.inningsScores.push(batter.runs);
        if (batter.out) a.dismissals += 1;
        else if (batter.ballsFaced > 0) a.notOuts += 1;
      }
      for (const bowler of inn.state.bowlers) {
        participants.add(bowler.playerId);
        teamOf.set(bowler.playerId, inn.bowlingTeamId);
        const a = get(bowler.playerId);
        a.ballsBowled += bowler.legalBalls;
        a.runsConceded += bowler.runsConceded;
        a.wickets += bowler.wickets;
        a.maidens += bowler.maidens;
      }
      // Fielding credits from wicket details
      for (const d of inn.state.deliveries) {
        if (!d.wicket?.fielderId) continue;
        participants.add(d.wicket.fielderId);
        teamOf.set(d.wicket.fielderId, inn.bowlingTeamId);
        const f = get(d.wicket.fielderId);
        if (d.wicket.dismissalType === 'CAUGHT') f.catches += 1;
        else if (d.wicket.dismissalType === 'RUN_OUT') f.runOuts += 1;
        else if (d.wicket.dismissalType === 'STUMPED') f.stumpings += 1;
      }
    }

    for (const playerId of participants) {
      const a = get(playerId);
      a.matches += 1;
      if (state.result.resultType === 'TIE') a.ties += 1;
      else if (state.result.resultType === 'WIN') {
        if (teamOf.get(playerId) === state.result.winnerTeamId) a.wins += 1;
        else a.losses += 1;
      }
    }
  }

  for (const legacy of await legacyStatsForScope(scope)) {
    const a = get(legacy.playerId);
    a.matches += legacy.matches;
    a.runs += legacy.runs;
    a.ballsFaced += legacy.ballsFaced ?? 0;
    a.dismissals += legacy.dismissals ?? 0;
    a.fours += legacy.fours ?? 0;
    a.sixes += legacy.sixes ?? 0;
    a.ballsBowled += legacy.ballsBowled ?? 0;
    a.runsConceded += legacy.runsConceded ?? 0;
    a.wickets += legacy.wickets;
    a.maidens += legacy.maidens ?? 0;
    a.catches += legacy.catches ?? 0;
    a.runOuts += legacy.runOuts ?? 0;
    a.stumpings += legacy.stumpings ?? 0;
    a.wins += legacy.wins ?? 0;
    a.losses += legacy.losses ?? 0;
    a.ties += legacy.ties ?? 0;
    // Per-innings scores are unknown for legacy seasons, so they simply
    // don't contribute to the consistency metric.
  }

  return [...aggregates.values()];
}
