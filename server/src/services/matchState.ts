import {
  computeInningsState,
  type InningsState,
} from '@cricket/shared';
import { prisma } from '../db.js';
import { notFound } from '../errors.js';
import { inningsConfigFor, toBallEvent } from './ballEvents.js';

export interface InningsView {
  id: string;
  number: number;
  battingTeamId: string;
  bowlingTeamId: string;
  target: number | null;
  state: InningsState;
}

export interface MatchStateView {
  matchId: string;
  status: string;
  innings: InningsView[];
  result: {
    resultType: 'WIN' | 'TIE' | null;
    winnerTeamId: string | null;
    summary: string | null;
  };
}

/** Replay every ball event and derive the complete current state of a match. */
export async function computeMatchState(matchId: string): Promise<MatchStateView> {
  const match = await prisma.match.findUnique({
    where: { id: matchId },
    include: {
      innings: { orderBy: { number: 'asc' }, include: { balls: true } },
      teamA: { include: { members: true } },
      teamB: { include: { members: true } },
    },
  });
  if (!match) throw notFound('Match');

  const innings: InningsView[] = [];
  let firstInningsTotal: number | null = null;

  for (const inn of match.innings) {
    const target = inn.number === 2 && firstInningsTotal != null ? firstInningsTotal + 1 : inn.target;
    const state = computeInningsState(
      inn.balls.map(toBallEvent),
      inningsConfigFor(match, target),
    );
    if (inn.number === 1) firstInningsTotal = state.totalRuns;
    innings.push({
      id: inn.id,
      number: inn.number,
      battingTeamId: inn.battingTeamId,
      bowlingTeamId: inn.bowlingTeamId,
      target,
      state,
    });
  }

  // Derive the result — never stored as authoritative, always recomputed.
  let resultType: 'WIN' | 'TIE' | null = null;
  let winnerTeamId: string | null = null;
  let summary: string | null = null;
  const [first, second] = innings;
  if (first && second && second.state.inningsComplete) {
    if (second.state.totalRuns > first.state.totalRuns) {
      resultType = 'WIN';
      winnerTeamId = second.battingTeamId;
      const wicketsInHand =
        (match.lastManStands ? match.playersPerSide : match.playersPerSide - 1) -
        second.state.wickets;
      summary = `Won by ${wicketsInHand} wicket${wicketsInHand === 1 ? '' : 's'}`;
    } else if (second.state.totalRuns < first.state.totalRuns) {
      resultType = 'WIN';
      winnerTeamId = first.battingTeamId;
      const margin = first.state.totalRuns - second.state.totalRuns;
      summary = `Won by ${margin} run${margin === 1 ? '' : 's'}`;
    } else {
      resultType = 'TIE';
      summary = 'Match tied';
    }
  }

  return {
    matchId: match.id,
    status: match.status,
    innings,
    result: { resultType, winnerTeamId, summary },
  };
}
