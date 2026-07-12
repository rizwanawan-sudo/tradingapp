import { Router } from 'express';
import { requireAuth } from '../auth.js';
import { prisma } from '../db.js';
import { asyncHandler, notFound } from '../errors.js';
import { buildAggregates } from '../services/aggregates.js';
import { computeMatchState } from '../services/matchState.js';

export const exportsRouter = Router();
exportsRouter.use(requireAuth);

function toCsv(headers: string[], rows: Array<Array<string | number | null>>): string {
  const escape = (v: string | number | null) => {
    if (v == null) return '';
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [headers.join(','), ...rows.map((r) => r.map(escape).join(','))].join('\n');
}

function sendCsv(res: Parameters<Parameters<Router['get']>[1]>[1], name: string, csv: string) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send(csv);
}

/** Player statistics export (career, or scoped by season/series via query). */
exportsRouter.get(
  '/stats.csv',
  asyncHandler(async (req, res) => {
    const scope = req.query.seasonId
      ? { seasonId: String(req.query.seasonId) }
      : req.query.seriesId
        ? { seriesId: String(req.query.seriesId) }
        : {};
    const aggregates = await buildAggregates(scope);
    const players = await prisma.player.findMany({
      where: { id: { in: aggregates.map((a) => a.playerId) } },
    });
    const nameOf = new Map(players.map((p) => [p.id, `${p.firstName} ${p.lastName}`]));
    const csv = toCsv(
      [
        'Player', 'Matches', 'Runs', 'BallsFaced', 'Fours', 'Sixes', 'Dismissals',
        'BattingAvg', 'StrikeRate', 'BallsBowled', 'RunsConceded', 'Wickets',
        'Economy', 'Maidens', 'Catches', 'RunOuts', 'Stumpings', 'Wins', 'Losses', 'Ties',
      ],
      aggregates.map((a) => [
        nameOf.get(a.playerId) ?? a.playerId,
        a.matches, a.runs, a.ballsFaced, a.fours, a.sixes, a.dismissals,
        a.dismissals ? +(a.runs / a.dismissals).toFixed(2) : null,
        a.ballsFaced ? +((a.runs / a.ballsFaced) * 100).toFixed(2) : null,
        a.ballsBowled, a.runsConceded, a.wickets,
        a.ballsBowled ? +((a.runsConceded / a.ballsBowled) * 6).toFixed(2) : null,
        a.maidens, a.catches, a.runOuts, a.stumpings, a.wins, a.losses, a.ties,
      ]),
    );
    sendCsv(res, 'player-stats.csv', csv);
  }),
);

/** Full ball-by-ball export for a match — the raw scientific record. */
exportsRouter.get(
  '/matches/:matchId/balls.csv',
  asyncHandler(async (req, res) => {
    const match = await prisma.match.findUnique({ where: { id: req.params.matchId } });
    if (!match) throw notFound('Match');
    const state = await computeMatchState(req.params.matchId);
    const players = await prisma.player.findMany();
    const nameOf = new Map(players.map((p) => [p.id, `${p.firstName} ${p.lastName}`]));
    const rows: Array<Array<string | number | null>> = [];
    for (const inn of state.innings) {
      for (const d of inn.state.deliveries) {
        rows.push([
          inn.number,
          d.overNumber,
          d.ballInOver,
          nameOf.get(d.strikerId) ?? d.strikerId,
          nameOf.get(d.nonStrikerId) ?? d.nonStrikerId,
          nameOf.get(d.bowlerId) ?? d.bowlerId,
          d.batterRuns,
          d.wallRuns,
          d.ranRuns,
          d.extraType,
          d.extraRuns,
          d.isLegal ? 1 : 0,
          d.strikeRotated ? 1 : 0,
          d.wicket?.dismissalType ?? null,
          d.wicket ? (nameOf.get(d.wicket.dismissedPlayerId) ?? d.wicket.dismissedPlayerId) : null,
          d.legWarning ? 1 : 0,
          d.legType,
          d.createdAt,
        ]);
      }
    }
    const csv = toCsv(
      [
        'Innings', 'Over', 'Ball', 'Striker', 'NonStriker', 'Bowler', 'BatterRuns',
        'WallRuns', 'RanRuns', 'ExtraType', 'ExtraRuns', 'Legal', 'StrikeRotated',
        'Dismissal', 'PlayerOut', 'LegWarning', 'LegType', 'Timestamp',
      ],
      rows,
    );
    sendCsv(res, `match-${match.number}-balls.csv`, csv);
  }),
);
