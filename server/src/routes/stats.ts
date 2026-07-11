import { Router } from 'express';
import { z } from 'zod';
import { DEFAULT_RANKING_CONFIG } from '@cricket/shared';
import { requireAuth, requireRole } from '../auth.js';
import { prisma } from '../db.js';
import { asyncHandler } from '../errors.js';
import { buildAggregates, type AggregateScope } from '../services/aggregates.js';
import { computeRankingsForScope, snapshotRankings } from '../services/rankings.js';

export const statsRouter = Router();
statsRouter.use(requireAuth);

function scopeFromQuery(query: Record<string, unknown>): AggregateScope {
  if (query.seriesId) return { seriesId: String(query.seriesId) };
  if (query.seasonId) return { seasonId: String(query.seasonId) };
  if (query.leagueId) return { leagueId: String(query.leagueId) };
  return {};
}

/** Raw aggregates (leaderboard source): batting, bowling, fielding, team record. */
statsRouter.get(
  '/aggregates',
  asyncHandler(async (req, res) => {
    const aggregates = await buildAggregates(scopeFromQuery(req.query));
    const players = await prisma.player.findMany({
      where: { id: { in: aggregates.map((a) => a.playerId) } },
      select: { id: true, firstName: true, lastName: true, nickname: true },
    });
    const nameOf = new Map(players.map((p) => [p.id, `${p.firstName} ${p.lastName}`]));
    res.json(
      aggregates.map((a) => ({
        ...a,
        name: nameOf.get(a.playerId) ?? a.playerId,
        battingAverage: a.dismissals > 0 ? +(a.runs / a.dismissals).toFixed(2) : null,
        strikeRate: a.ballsFaced > 0 ? +((a.runs / a.ballsFaced) * 100).toFixed(2) : null,
        economy: a.ballsBowled > 0 ? +((a.runsConceded / a.ballsBowled) * 6).toFixed(2) : null,
        bowlingAverage: a.wickets > 0 ? +(a.runsConceded / a.wickets).toFixed(2) : null,
        winPct:
          a.wins + a.losses + a.ties > 0
            ? +((a.wins / (a.wins + a.losses + a.ties)) * 100).toFixed(1)
            : null,
      })),
    );
  }),
);

statsRouter.get(
  '/rankings',
  asyncHandler(async (req, res) => {
    res.json(await computeRankingsForScope(scopeFromQuery(req.query)));
  }),
);

const snapshotSchema = z.object({
  scope: z.enum(['MATCH', 'SERIES', 'SEASON', 'CAREER']),
  scopeId: z.string(),
  leagueId: z.string().uuid().nullish(),
});

statsRouter.post(
  '/rankings/snapshot',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    const input = snapshotSchema.parse(req.body);
    const aggregateScope: AggregateScope =
      input.scope === 'MATCH'
        ? { matchIds: [input.scopeId] }
        : input.scope === 'SERIES'
          ? { seriesId: input.scopeId }
          : input.scope === 'SEASON'
            ? { seasonId: input.scopeId }
            : input.leagueId
              ? { leagueId: input.leagueId }
              : {};
    const rankings = await snapshotRankings(
      input.scope,
      input.scopeId,
      aggregateScope,
      input.leagueId ?? null,
    );
    res.status(201).json(rankings);
  }),
);

statsRouter.get(
  '/rankings/snapshots',
  asyncHandler(async (req, res) => {
    const where: Record<string, string> = {};
    if (req.query.scope) where.scope = String(req.query.scope);
    if (req.query.scopeId) where.scopeId = String(req.query.scopeId);
    const snapshots = await prisma.rankingSnapshot.findMany({
      where,
      orderBy: { computedAt: 'desc' },
      take: 50,
    });
    res.json(
      snapshots.map((s) => ({ ...s, data: JSON.parse(s.dataJson), dataJson: undefined })),
    );
  }),
);

/** Ranking configuration: view the active formula, update weights at runtime. */
statsRouter.get(
  '/ranking-config',
  asyncHandler(async (_req, res) => {
    const record = await prisma.rankingConfigRecord.findFirst({ where: { isActive: true } });
    res.json(record ? JSON.parse(record.configJson) : DEFAULT_RANKING_CONFIG);
  }),
);

statsRouter.put(
  '/ranking-config',
  requireRole('ADMIN'),
  asyncHandler(async (req, res) => {
    // Stored as-is; the shared engine validates shape at compute time. Basic checks:
    const config = z
      .object({
        name: z.string().min(1),
        categoryWeights: z.object({
          batting: z.number().min(0),
          bowling: z.number().min(0),
          performance: z.number().min(0),
          fielding: z.number().min(0),
        }),
      })
      .passthrough()
      .parse(req.body);
    await prisma.$transaction([
      prisma.rankingConfigRecord.updateMany({ data: { isActive: false } }),
      prisma.rankingConfigRecord.upsert({
        where: { name: config.name },
        create: { name: config.name, configJson: JSON.stringify(config), isActive: true },
        update: { configJson: JSON.stringify(config), isActive: true },
      }),
    ]);
    res.json(config);
  }),
);

/** Team standings for a season: wins/losses per series team. */
statsRouter.get(
  '/standings',
  asyncHandler(async (req, res) => {
    const seasonId = String(req.query.seasonId ?? '');
    const matches = await prisma.match.findMany({
      where: { series: { seasonId }, status: 'COMPLETED' },
      include: { teamA: { include: { captain: true } }, teamB: { include: { captain: true } } },
    });
    // Teams are re-drafted each series, so standings are per captain.
    const rows = new Map<
      string,
      { captainId: string; name: string; played: number; wins: number; losses: number; ties: number }
    >();
    const bump = (captainId: string, name: string, result: 'W' | 'L' | 'T') => {
      let r = rows.get(captainId);
      if (!r) {
        r = { captainId, name, played: 0, wins: 0, losses: 0, ties: 0 };
        rows.set(captainId, r);
      }
      r.played += 1;
      if (result === 'W') r.wins += 1;
      else if (result === 'L') r.losses += 1;
      else r.ties += 1;
    };
    for (const m of matches) {
      const nameA = `${m.teamA.captain.firstName} ${m.teamA.captain.lastName}`;
      const nameB = `${m.teamB.captain.firstName} ${m.teamB.captain.lastName}`;
      if (m.resultType === 'TIE') {
        bump(m.teamA.captainId, nameA, 'T');
        bump(m.teamB.captainId, nameB, 'T');
      } else if (m.winnerTeamId === m.teamAId) {
        bump(m.teamA.captainId, nameA, 'W');
        bump(m.teamB.captainId, nameB, 'L');
      } else if (m.winnerTeamId === m.teamBId) {
        bump(m.teamB.captainId, nameB, 'W');
        bump(m.teamA.captainId, nameA, 'L');
      }
    }
    const standings = [...rows.values()]
      .map((r) => ({ ...r, winPct: r.played ? +((r.wins / r.played) * 100).toFixed(1) : 0 }))
      .sort((a, b) => b.winPct - a.winPct || b.wins - a.wins);
    res.json(standings);
  }),
);
