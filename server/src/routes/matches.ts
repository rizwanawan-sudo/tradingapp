import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth.js';
import { audit } from '../audit.js';
import { prisma } from '../db.js';
import { ApiError, asyncHandler, notFound } from '../errors.js';
import { computeMatchState } from '../services/matchState.js';

export const matchesRouter = Router();
matchesRouter.use(requireAuth);

const matchSchema = z.object({
  seriesId: z.string().uuid(),
  number: z.number().int().min(1).max(3),
  teamAId: z.string().uuid(),
  teamBId: z.string().uuid(),
  oversPerInnings: z.number().int().min(1).max(50).default(6),
  playersPerSide: z.number().int().min(2).max(11).default(6),
  lastManStands: z.boolean().default(false),
  battingPowerplayOver: z.number().int().positive().nullish(),
  bowlingPowerplayOver: z.number().int().positive().nullish(),
  scorerId: z.string().uuid().nullish(),
  scheduledAt: z.string().datetime().nullish(),
});

matchesRouter.post(
  '/',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const input = matchSchema.parse(req.body);
    const match = await prisma.match.create({
      data: {
        seriesId: input.seriesId,
        number: input.number,
        teamAId: input.teamAId,
        teamBId: input.teamBId,
        oversPerInnings: input.oversPerInnings,
        playersPerSide: input.playersPerSide,
        lastManStands: input.lastManStands,
        battingPowerplayOver: input.battingPowerplayOver ?? null,
        bowlingPowerplayOver: input.bowlingPowerplayOver ?? null,
        scorerId: input.scorerId ?? null,
        scheduledAt: input.scheduledAt ? new Date(input.scheduledAt) : null,
      },
    });
    await audit(req.user!.id, 'MATCH_CREATED', 'Match', match.id);
    res.status(201).json(match);
  }),
);

const startSchema = z.object({
  tossWinnerTeamId: z.string().uuid(),
  tossDecision: z.enum(['BAT', 'BOWL']),
  battingPowerplayOver: z.number().int().positive().nullish(),
  bowlingPowerplayOver: z.number().int().positive().nullish(),
});

/** Start the match: records the toss, powerplay designations, creates innings 1. */
matchesRouter.post(
  '/:matchId/start',
  requireRole('ADMIN', 'SCORER'),
  asyncHandler(async (req, res) => {
    const input = startSchema.parse(req.body);
    const match = await prisma.match.findUnique({ where: { id: req.params.matchId } });
    if (!match) throw notFound('Match');
    if (match.status !== 'SCHEDULED') throw new ApiError(400, 'Match already started');
    if (input.tossWinnerTeamId !== match.teamAId && input.tossWinnerTeamId !== match.teamBId) {
      throw new ApiError(400, 'Toss winner must be one of the two teams');
    }

    const tossWinnerBats = input.tossDecision === 'BAT';
    const battingTeamId = tossWinnerBats
      ? input.tossWinnerTeamId
      : input.tossWinnerTeamId === match.teamAId
        ? match.teamBId
        : match.teamAId;
    const bowlingTeamId = battingTeamId === match.teamAId ? match.teamBId : match.teamAId;

    const [updated, innings] = await prisma.$transaction([
      prisma.match.update({
        where: { id: match.id },
        data: {
          status: 'LIVE',
          tossWinnerTeamId: input.tossWinnerTeamId,
          tossDecision: input.tossDecision,
          battingPowerplayOver: input.battingPowerplayOver ?? match.battingPowerplayOver,
          bowlingPowerplayOver: input.bowlingPowerplayOver ?? match.bowlingPowerplayOver,
        },
      }),
      prisma.innings.create({
        data: { matchId: match.id, number: 1, battingTeamId, bowlingTeamId },
      }),
    ]);
    await audit(req.user!.id, 'MATCH_STARTED', 'Match', match.id, input);
    res.json({ match: updated, innings });
  }),
);

/**
 * Open the second innings once the first is complete. Idempotent, and accepts
 * an optional client-generated `id` so offline scorers can pre-create the
 * innings locally and replay this call during sync.
 */
matchesRouter.post(
  '/:matchId/innings/next',
  requireRole('ADMIN', 'SCORER'),
  asyncHandler(async (req, res) => {
    const body = z.object({ id: z.string().uuid().optional() }).parse(req.body ?? {});
    const existing = await prisma.innings.findUnique({
      where: { matchId_number: { matchId: req.params.matchId, number: 2 } },
    });
    if (existing) {
      res.json(existing);
      return;
    }
    const state = await computeMatchState(req.params.matchId);
    const first = state.innings.find((i) => i.number === 1);
    if (!first) throw new ApiError(400, 'First innings has not started');
    if (!first.state.inningsComplete) {
      throw new ApiError(400, 'First innings is not complete');
    }
    const innings = await prisma.innings.create({
      data: {
        ...(body.id ? { id: body.id } : {}),
        matchId: req.params.matchId,
        number: 2,
        battingTeamId: first.bowlingTeamId,
        bowlingTeamId: first.battingTeamId,
        target: first.state.totalRuns + 1,
      },
    });
    await audit(req.user!.id, 'INNINGS_STARTED', 'Innings', innings.id, { number: 2 });
    res.status(201).json(innings);
  }),
);

/** Complete the match: result is DERIVED from the events and cached for listing. */
matchesRouter.post(
  '/:matchId/complete',
  requireRole('ADMIN', 'SCORER'),
  asyncHandler(async (req, res) => {
    const current = await prisma.match.findUnique({ where: { id: req.params.matchId } });
    if (!current) throw notFound('Match');
    if (current.status === 'COMPLETED') {
      res.json(current); // idempotent for offline sync replay
      return;
    }
    const state = await computeMatchState(req.params.matchId);
    if (!state.result.resultType) {
      throw new ApiError(400, 'Match is not finished — second innings incomplete');
    }
    const match = await prisma.match.update({
      where: { id: req.params.matchId },
      data: {
        status: 'COMPLETED',
        resultType: state.result.resultType,
        winnerTeamId: state.result.winnerTeamId,
        resultSummary: state.result.summary,
        completedAt: new Date(),
      },
    });
    await audit(req.user!.id, 'MATCH_COMPLETED', 'Match', match.id, state.result);
    res.json(match);
  }),
);

/**
 * Full match bundle for scoring clients: match, teams with players, innings,
 * and EVERY ball event — enough to download once and score fully offline.
 */
matchesRouter.get(
  '/:matchId',
  asyncHandler(async (req, res) => {
    const match = await prisma.match.findUnique({
      where: { id: req.params.matchId },
      include: {
        series: { include: { season: { include: { league: true } } } },
        teamA: { include: { captain: true, members: { include: { player: true } } } },
        teamB: { include: { captain: true, members: { include: { player: true } } } },
        innings: { orderBy: { number: 'asc' }, include: { balls: true } },
      },
    });
    if (!match) throw notFound('Match');
    res.json(match);
  }),
);

/** Derived live state (score, batters, bowlers, overs, result). */
matchesRouter.get(
  '/:matchId/state',
  asyncHandler(async (req, res) => {
    res.json(await computeMatchState(req.params.matchId));
  }),
);

matchesRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const where = req.query.seriesId ? { seriesId: String(req.query.seriesId) } : {};
    const matches = await prisma.match.findMany({
      where,
      include: { teamA: true, teamB: true, series: true },
      orderBy: [{ createdAt: 'desc' }],
      take: 100,
    });
    res.json(matches);
  }),
);
