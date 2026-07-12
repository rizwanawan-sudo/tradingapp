import { Router } from 'express';
import { z } from 'zod';
import {
  computeInningsState,
  latestRevisionFor,
  nextSequence,
  validateNextBowler,
} from '@cricket/shared';
import { requireAuth, requireRole } from '../auth.js';
import { audit } from '../audit.js';
import { prisma } from '../db.js';
import { ApiError, asyncHandler, notFound } from '../errors.js';
import { inningsConfigFor, toBallEvent } from '../services/ballEvents.js';

export const scoringRouter = Router();
scoringRouter.use(requireAuth, requireRole('ADMIN', 'SCORER'));

const wicketSchema = z.object({
  dismissalType: z.enum([
    'BOWLED',
    'CAUGHT',
    'RUN_OUT',
    'LBW',
    'ROOF',
    'STUMPED',
    'HIT_WICKET',
    'RETIRED',
    'OTHER',
  ]),
  dismissedPlayerId: z.string(),
  fielderId: z.string().nullish(),
  description: z.string().nullish(),
});

const ballEventSchema = z.object({
  id: z.string().uuid(),
  sequence: z.number().int().positive(),
  revision: z.number().int().min(0),
  voided: z.boolean(),
  strikerId: z.string(),
  nonStrikerId: z.string(),
  bowlerId: z.string(),
  batterRuns: z.number().int().min(0).max(8),
  wallRuns: z.number().int().min(0).max(2),
  ranRuns: z.number().int().min(0).max(6),
  extraType: z.enum(['WIDE', 'NO_BALL', 'BYE', 'LEG_BYE']).nullable(),
  extraRuns: z.number().int().min(0).max(10),
  strikeRotated: z.boolean(),
  wicket: wicketSchema.nullable(),
  legWarning: z.boolean(),
  legType: z.enum(['LBW', 'ROOF']).nullable(),
  createdAt: z.string().datetime(),
});

const batchSchema = z.object({ events: z.array(ballEventSchema).min(1).max(500) });

async function assertCanScore(userId: string, role: string, matchId: string) {
  if (role === 'ADMIN') return;
  const match = await prisma.match.findUnique({ where: { id: matchId } });
  if (!match) throw notFound('Match');
  if (match.scorerId && match.scorerId !== userId) {
    throw new ApiError(403, 'You are not the assigned scorer for this match');
  }
}

/**
 * Idempotent batch append — the offline sync endpoint.
 *
 * Events carry client-generated UUIDs and client-assigned (sequence, revision)
 * coordinates. Semantics per event:
 *  - id already stored          → skipped (safe retry)
 *  - (sequence, revision) taken by a DIFFERENT id → rejected as a conflict;
 *    the client re-bases by bumping the revision. Events are never mutated.
 */
scoringRouter.post(
  '/innings/:inningsId/events',
  asyncHandler(async (req, res) => {
    const { events } = batchSchema.parse(req.body);
    const innings = await prisma.innings.findUnique({
      where: { id: req.params.inningsId },
      include: { match: true },
    });
    if (!innings) throw notFound('Innings');
    if (innings.match.status === 'COMPLETED' && req.user!.role !== 'ADMIN') {
      throw new ApiError(403, 'Match is completed — only an admin may correct history');
    }
    await assertCanScore(req.user!.id, req.user!.role, innings.matchId);

    const existing = await prisma.ballDelivery.findMany({
      where: { inningsId: innings.id },
      select: { id: true, sequence: true, revision: true },
    });
    const byId = new Set(existing.map((e) => e.id));
    const byCoord = new Map(existing.map((e) => [`${e.sequence}:${e.revision}`, e.id]));

    const accepted: string[] = [];
    const skipped: string[] = [];
    const conflicts: Array<{ id: string; reason: string }> = [];
    const toInsert = [];

    for (const e of events) {
      if (byId.has(e.id)) {
        skipped.push(e.id);
        continue;
      }
      const coordOwner = byCoord.get(`${e.sequence}:${e.revision}`);
      if (coordOwner && coordOwner !== e.id) {
        conflicts.push({
          id: e.id,
          reason: `sequence ${e.sequence} revision ${e.revision} already exists — rebase with a higher revision`,
        });
        continue;
      }
      byCoord.set(`${e.sequence}:${e.revision}`, e.id);
      accepted.push(e.id);
      toInsert.push({
        id: e.id,
        inningsId: innings.id,
        sequence: e.sequence,
        revision: e.revision,
        voided: e.voided,
        strikerId: e.strikerId,
        nonStrikerId: e.nonStrikerId,
        bowlerId: e.bowlerId,
        batterRuns: e.batterRuns,
        wallRuns: e.wallRuns,
        ranRuns: e.ranRuns,
        extraType: e.extraType,
        extraRuns: e.extraRuns,
        strikeRotated: e.strikeRotated,
        wicketJson: e.wicket ? JSON.stringify(e.wicket) : null,
        legWarning: e.legWarning,
        legType: e.legType,
        scorerId: req.user!.id,
        clientCreatedAt: new Date(e.createdAt),
      });
    }

    if (toInsert.length > 0) {
      await prisma.ballDelivery.createMany({ data: toInsert });
      await audit(req.user!.id, 'BALLS_APPENDED', 'Innings', innings.id, {
        count: toInsert.length,
        voided: toInsert.filter((e) => e.voided).length,
      });
    }

    res.json({ accepted, skipped, conflicts });
  }),
);

/** Online convenience: undo the last effective ball by appending a voided revision. */
scoringRouter.post(
  '/innings/:inningsId/undo',
  asyncHandler(async (req, res) => {
    const innings = await prisma.innings.findUnique({
      where: { id: req.params.inningsId },
      include: { balls: true, match: true },
    });
    if (!innings) throw notFound('Innings');
    await assertCanScore(req.user!.id, req.user!.role, innings.matchId);

    const events = innings.balls.map(toBallEvent);
    const state = computeInningsState(events, inningsConfigFor(innings.match, innings.target));
    const last = state.deliveries[state.deliveries.length - 1];
    if (!last) throw new ApiError(400, 'Nothing to undo');
    const latest = latestRevisionFor(events, last.sequence)!;

    const voidRow = await prisma.ballDelivery.create({
      data: {
        id: crypto.randomUUID(),
        inningsId: innings.id,
        sequence: last.sequence,
        revision: latest.revision + 1,
        voided: true,
        strikerId: last.strikerId,
        nonStrikerId: last.nonStrikerId,
        bowlerId: last.bowlerId,
        scorerId: req.user!.id,
        clientCreatedAt: new Date(),
      },
    });
    await audit(req.user!.id, 'BALL_VOIDED', 'BallDelivery', voidRow.id, {
      sequence: last.sequence,
    });
    res.json({ voidedSequence: last.sequence });
  }),
);

/** Ball-by-ball audit trail including every revision and void. */
scoringRouter.get(
  '/innings/:inningsId/history',
  asyncHandler(async (req, res) => {
    const balls = await prisma.ballDelivery.findMany({
      where: { inningsId: req.params.inningsId },
      orderBy: [{ sequence: 'asc' }, { revision: 'asc' }],
      include: { scorer: { select: { id: true, name: true } } },
    });
    res.json(balls);
  }),
);

/** Validate a bowler for the next over against the league's bowling rules. */
scoringRouter.get(
  '/innings/:inningsId/bowler-check/:bowlerId',
  asyncHandler(async (req, res) => {
    const innings = await prisma.innings.findUnique({
      where: { id: req.params.inningsId },
      include: {
        balls: true,
        match: true,
        bowlingTeam: { include: { members: true } },
      },
    });
    if (!innings) throw notFound('Innings');
    const state = computeInningsState(
      innings.balls.map(toBallEvent),
      inningsConfigFor(innings.match, innings.target),
    );
    const side = innings.bowlingTeam.members.map((m) => m.playerId);
    res.json(validateNextBowler(state, side, req.params.bowlerId));
  }),
);

/** Server-computed next sequence — handy for online clients joining mid-innings. */
scoringRouter.get(
  '/innings/:inningsId/next-sequence',
  asyncHandler(async (req, res) => {
    const balls = await prisma.ballDelivery.findMany({
      where: { inningsId: req.params.inningsId },
    });
    res.json({ nextSequence: nextSequence(balls.map(toBallEvent)) });
  }),
);
