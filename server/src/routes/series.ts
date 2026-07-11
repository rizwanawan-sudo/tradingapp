import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../auth.js';
import { audit } from '../audit.js';
import { prisma } from '../db.js';
import { ApiError, asyncHandler, notFound } from '../errors.js';
import { suggestSelection } from '../services/selection.js';

export const seriesRouter = Router();
seriesRouter.use(requireAuth);

const seriesSchema = z.object({
  seasonId: z.string().uuid(),
  number: z.number().int().positive(),
  name: z.string().min(1),
  startDate: z.string().datetime().nullish(),
});

seriesRouter.post(
  '/',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const input = seriesSchema.parse(req.body);
    const series = await prisma.series.create({
      data: {
        seasonId: input.seasonId,
        number: input.number,
        name: input.name,
        startDate: input.startDate ? new Date(input.startDate) : null,
        status: 'AVAILABILITY',
      },
    });
    await audit(req.user!.id, 'SERIES_CREATED', 'Series', series.id);
    res.status(201).json(series);
  }),
);

seriesRouter.get(
  '/:seriesId',
  asyncHandler(async (req, res) => {
    const series = await prisma.series.findUnique({
      where: { id: req.params.seriesId },
      include: {
        season: { include: { league: true } },
        availabilities: { include: { player: true } },
        selections: { include: { player: true } },
        teams: { include: { captain: true, members: { include: { player: true } } } },
        draftPicks: { orderBy: { pickNumber: 'asc' }, include: { player: true } },
        matches: { orderBy: { number: 'asc' } },
      },
    });
    if (!series) throw notFound('Series');
    res.json(series);
  }),
);

const statusSchema = z.object({
  status: z.enum(['SCHEDULED', 'AVAILABILITY', 'SELECTION', 'DRAFT', 'IN_PROGRESS', 'COMPLETED']),
});

seriesRouter.patch(
  '/:seriesId/status',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const { status } = statusSchema.parse(req.body);
    const series = await prisma.series.update({
      where: { id: req.params.seriesId },
      data: { status },
    });
    await audit(req.user!.id, 'SERIES_STATUS_CHANGED', 'Series', series.id, { status });
    res.json(series);
  }),
);

// --- Availability -----------------------------------------------------------

const availabilitySchema = z.object({
  playerId: z.string().uuid(),
  status: z.enum(['AVAILABLE', 'UNAVAILABLE', 'MAYBE']),
  note: z.string().nullish(),
});

seriesRouter.put(
  '/:seriesId/availability',
  asyncHandler(async (req, res) => {
    const input = availabilitySchema.parse(req.body);
    const user = req.user!;
    if (user.role !== 'ADMIN' && user.playerId !== input.playerId) {
      throw new ApiError(403, 'Players can only submit their own availability');
    }
    const availability = await prisma.availability.upsert({
      where: { seriesId_playerId: { seriesId: req.params.seriesId, playerId: input.playerId } },
      create: {
        seriesId: req.params.seriesId,
        playerId: input.playerId,
        status: input.status,
        note: input.note ?? null,
      },
      update: { status: input.status, note: input.note ?? null },
    });
    await audit(user.id, 'AVAILABILITY_SUBMITTED', 'Availability', availability.id, input);
    res.json(availability);
  }),
);

// --- Selection ---------------------------------------------------------------

seriesRouter.get(
  '/:seriesId/selection/suggest',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const squadSize = req.query.squadSize ? Number(req.query.squadSize) : 12;
    res.json(await suggestSelection(req.params.seriesId, squadSize));
  }),
);

const confirmSelectionSchema = z.object({
  selections: z
    .array(
      z.object({
        playerId: z.string().uuid(),
        selected: z.boolean(),
        reason: z.string().nullish(),
      }),
    )
    .min(1),
});

/**
 * Persist the final selection decision for every candidate — selected or not —
 * with the fairness context frozen for the historical record.
 */
seriesRouter.post(
  '/:seriesId/selection/confirm',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const { selections } = confirmSelectionSchema.parse(req.body);
    const candidates = await suggestSelection(req.params.seriesId);
    const byPlayer = new Map(candidates.map((c) => [c.playerId, c]));

    const results = await prisma.$transaction(
      selections.map((s) => {
        const context = byPlayer.get(s.playerId);
        return prisma.seriesSelection.upsert({
          where: {
            seriesId_playerId: { seriesId: req.params.seriesId, playerId: s.playerId },
          },
          create: {
            seriesId: req.params.seriesId,
            playerId: s.playerId,
            selected: s.selected,
            reason: s.reason ?? null,
            contextJson: JSON.stringify(context ?? {}),
            decidedById: req.user!.id,
          },
          update: {
            selected: s.selected,
            reason: s.reason ?? null,
            contextJson: JSON.stringify(context ?? {}),
            decidedById: req.user!.id,
            decidedAt: new Date(),
          },
        });
      }),
    );
    await audit(req.user!.id, 'SELECTION_DECIDED', 'Series', req.params.seriesId, {
      selected: selections.filter((s) => s.selected).map((s) => s.playerId),
    });
    res.json(results);
  }),
);

// --- Teams & captains --------------------------------------------------------

const teamSchema = z.object({
  name: z.string().min(1),
  captainId: z.string().uuid(),
});

seriesRouter.post(
  '/:seriesId/teams',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const input = teamSchema.parse(req.body);
    const existing = await prisma.team.count({ where: { seriesId: req.params.seriesId } });
    if (existing >= 2) throw new ApiError(400, 'A series has exactly two teams');
    const team = await prisma.team.create({
      data: { seriesId: req.params.seriesId, name: input.name, captainId: input.captainId },
    });
    // The captain is automatically a member of their own team.
    await prisma.teamMember.create({ data: { teamId: team.id, playerId: input.captainId } });
    await audit(req.user!.id, 'CAPTAIN_ASSIGNED', 'Team', team.id, {
      captainId: input.captainId,
    });
    res.status(201).json(team);
  }),
);

// --- Draft -------------------------------------------------------------------

/**
 * Suggested draft order: available selected players not yet picked, ranked by
 * career batting+bowling contribution so captains alternate over a fair pool.
 * Captains may ignore it entirely (manual override) — `suggested` records
 * whether the suggestion was followed.
 */
seriesRouter.get(
  '/:seriesId/draft/pool',
  asyncHandler(async (req, res) => {
    const [selections, picks, teams] = await Promise.all([
      prisma.seriesSelection.findMany({
        where: { seriesId: req.params.seriesId, selected: true },
        include: { player: true },
      }),
      prisma.draftPick.findMany({
        where: { seriesId: req.params.seriesId },
        orderBy: { pickNumber: 'asc' },
      }),
      prisma.team.findMany({ where: { seriesId: req.params.seriesId } }),
    ]);
    const picked = new Set(picks.map((p) => p.playerId));
    const captains = new Set(teams.map((t) => t.captainId));
    const pool = selections
      .filter((s) => !picked.has(s.playerId) && !captains.has(s.playerId))
      .map((s) => ({ playerId: s.playerId, name: `${s.player.firstName} ${s.player.lastName}` }));
    // Snake order: A B B A A B ... keeps the draft fair with 2 teams.
    const nextPickNumber = picks.length + 1;
    const round = Math.ceil(nextPickNumber / teams.length);
    const indexInRound = (nextPickNumber - 1) % teams.length;
    const orderedTeams = round % 2 === 1 ? teams : [...teams].reverse();
    res.json({
      pool,
      nextPickNumber,
      nextTeamId: orderedTeams[indexInRound]?.id ?? null,
    });
  }),
);

const pickSchema = z.object({
  teamId: z.string().uuid(),
  playerId: z.string().uuid(),
  suggested: z.boolean().optional(),
});

seriesRouter.post(
  '/:seriesId/draft/picks',
  requireRole('ADMIN', 'PLAYER'), // captains are players; admin can drive the draft
  asyncHandler(async (req, res) => {
    const input = pickSchema.parse(req.body);
    const seriesId = req.params.seriesId;

    const selection = await prisma.seriesSelection.findUnique({
      where: { seriesId_playerId: { seriesId, playerId: input.playerId } },
    });
    if (!selection?.selected) {
      throw new ApiError(400, 'Player was not selected for this series');
    }
    const team = await prisma.team.findFirst({
      where: { id: input.teamId, seriesId },
      include: { members: true },
    });
    if (!team) throw notFound('Team');
    // Captains may only pick for their own team; admins for anyone.
    const user = req.user!;
    if (user.role !== 'ADMIN' && user.playerId !== team.captainId) {
      throw new ApiError(403, 'Only the captain may pick for this team');
    }
    if (team.members.length >= 6) throw new ApiError(400, 'Team is full (6 players)');

    const pickCount = await prisma.draftPick.count({ where: { seriesId } });
    const [pick] = await prisma.$transaction([
      prisma.draftPick.create({
        data: {
          seriesId,
          teamId: input.teamId,
          playerId: input.playerId,
          pickNumber: pickCount + 1,
          suggested: input.suggested ?? false,
        },
      }),
      prisma.teamMember.create({ data: { teamId: input.teamId, playerId: input.playerId } }),
    ]);
    await audit(user.id, 'DRAFT_PICK', 'DraftPick', pick.id, input);
    res.status(201).json(pick);
  }),
);
