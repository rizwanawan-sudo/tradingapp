import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth.js';
import { audit } from '../audit.js';
import { prisma } from '../db.js';
import { ApiError, asyncHandler, notFound } from '../errors.js';
import { buildAggregates } from '../services/aggregates.js';

export const playersRouter = Router();
playersRouter.use(requireAuth);

const playerSchema = z.object({
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  nickname: z.string().nullish(),
  battingStyle: z.enum(['RIGHT_HAND', 'LEFT_HAND']).nullish(),
  bowlingStyle: z.string().nullish(),
  photoUrl: z.string().url().nullish(),
  bio: z.string().nullish(),
  isActive: z.boolean().optional(),
});

playersRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    const players = await prisma.player.findMany({ orderBy: [{ firstName: 'asc' }] });
    res.json(players);
  }),
);

playersRouter.post(
  '/',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const input = playerSchema.parse(req.body);
    const player = await prisma.player.create({ data: input });
    await audit(req.user!.id, 'PLAYER_CREATED', 'Player', player.id);
    res.status(201).json(player);
  }),
);

playersRouter.patch(
  '/:playerId',
  asyncHandler(async (req, res) => {
    const user = req.user!;
    // Players may maintain their own profile; admins anyone's.
    if (user.role !== 'ADMIN' && user.playerId !== req.params.playerId) {
      throw new ApiError(403, 'You can only edit your own profile');
    }
    const input = playerSchema.partial().parse(req.body);
    const player = await prisma.player.update({ where: { id: req.params.playerId }, data: input });
    await audit(user.id, 'PLAYER_UPDATED', 'Player', player.id, input);
    res.json(player);
  }),
);

/** Full player profile: bio, participation history, career + per-season stats. */
playersRouter.get(
  '/:playerId/profile',
  asyncHandler(async (req, res) => {
    const player = await prisma.player.findUnique({
      where: { id: req.params.playerId },
      include: {
        registrations: { include: { season: { include: { league: true } } } },
        captainedTeams: { include: { series: true } },
        teamMemberships: { include: { team: { include: { series: true } } } },
        availabilities: { orderBy: { updatedAt: 'desc' }, take: 20 },
        selections: { orderBy: { decidedAt: 'desc' }, take: 20 },
      },
    });
    if (!player) throw notFound('Player');

    const career = (await buildAggregates({})).find((a) => a.playerId === player.id) ?? null;
    const seasons = [];
    for (const reg of player.registrations) {
      const seasonAggregates = await buildAggregates({ seasonId: reg.seasonId });
      seasons.push({
        season: reg.season,
        stats: seasonAggregates.find((a) => a.playerId === player.id) ?? null,
      });
    }

    res.json({ player, career, seasons });
  }),
);
