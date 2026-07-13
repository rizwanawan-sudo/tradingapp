import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth.js';
import { audit } from '../audit.js';
import { prisma } from '../db.js';
import { ApiError, asyncHandler, notFound } from '../errors.js';

export const leaguesRouter = Router();
leaguesRouter.use(requireAuth);

const leagueSchema = z.object({
  name: z.string().min(1),
  description: z.string().nullish(),
  rules: z.record(z.unknown()).optional(),
});

leaguesRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const leagues = await prisma.league.findMany({
      include: { seasons: { orderBy: { year: 'desc' } } },
      orderBy: { name: 'asc' },
    });
    res.json(leagues);
  }),
);

leaguesRouter.post(
  '/',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const input = leagueSchema.parse(req.body);
    const league = await prisma.league.create({
      data: {
        name: input.name,
        description: input.description ?? null,
        rulesJson: JSON.stringify(input.rules ?? {}),
      },
    });
    await audit(req.user!.id, 'LEAGUE_CREATED', 'League', league.id);
    res.status(201).json(league);
  }),
);

const seasonSchema = z.object({
  name: z.string().min(1),
  year: z.number().int(),
  startDate: z.string().datetime().nullish(),
  endDate: z.string().datetime().nullish(),
  rules: z.record(z.unknown()).optional(),
});

leaguesRouter.post(
  '/:leagueId/seasons',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const input = seasonSchema.parse(req.body);
    const season = await prisma.season.create({
      data: {
        leagueId: req.params.leagueId,
        name: input.name,
        year: input.year,
        startDate: input.startDate ? new Date(input.startDate) : null,
        endDate: input.endDate ? new Date(input.endDate) : null,
        rulesJson: JSON.stringify(input.rules ?? {}),
      },
    });
    await audit(req.user!.id, 'SEASON_CREATED', 'Season', season.id);
    res.status(201).json(season);
  }),
);

leaguesRouter.get(
  '/seasons/:seasonId',
  asyncHandler(async (req, res) => {
    const season = await prisma.season.findUnique({
      where: { id: req.params.seasonId },
      include: {
        league: true,
        registrations: { include: { player: true } },
        series: { orderBy: { number: 'asc' }, include: { matches: true } },
        legacyStats: { include: { player: true } },
        legacyMatches: { orderBy: { playedAt: 'asc' } },
      },
    });
    if (!season) throw notFound('Season');
    res.json(season);
  }),
);

// Season registration: players may register themselves; admins anyone.
const registerSchema = z.object({ playerId: z.string().uuid() });

leaguesRouter.post(
  '/seasons/:seasonId/registrations',
  asyncHandler(async (req, res) => {
    const { playerId } = registerSchema.parse(req.body);
    const user = req.user!;
    if (user.role !== 'ADMIN' && user.playerId !== playerId) {
      throw new ApiError(403, 'Players can only register themselves');
    }
    const registration = await prisma.registration.upsert({
      where: { seasonId_playerId: { seasonId: req.params.seasonId, playerId } },
      create: { seasonId: req.params.seasonId, playerId },
      update: {},
    });
    await audit(user.id, 'PLAYER_REGISTERED', 'Registration', registration.id, { playerId });
    res.status(201).json(registration);
  }),
);

leaguesRouter.delete(
  '/seasons/:seasonId/registrations/:playerId',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    await prisma.registration.delete({
      where: {
        seasonId_playerId: { seasonId: req.params.seasonId, playerId: req.params.playerId },
      },
    });
    await audit(req.user!.id, 'REGISTRATION_REMOVED', 'Registration', req.params.playerId);
    res.status(204).end();
  }),
);
