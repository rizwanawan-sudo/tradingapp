/**
 * Import historical seasons from the pre-app "Cricket Winter YY/YY"
 * spreadsheets, via a normalized JSON file:
 *
 *   npx tsx scripts/import-legacy.ts path/to/legacy.json
 *
 * JSON shape (all stat fields optional — old sheets vary):
 * {
 *   "league": "Winter League",
 *   "seasons": [
 *     {
 *       "name": "Cricket Winter 21/22",
 *       "year": 2021,
 *       "players": [
 *         { "name": "Faraz Hasan", "nickname": "Faraz1",
 *           "stats": { "matches": 18, "runs": 240, "wickets": 12,
 *                      "ballsFaced": 190, "dismissals": 14, "fours": 20,
 *                      "sixes": 4, "ballsBowled": 96, "runsConceded": 150,
 *                      "catches": 6, "runOuts": 2, "wins": 10, "losses": 8 } }
 *       ],
 *       "matches": [
 *         { "title": "Series 3 Game 2", "date": "2022-01-16",
 *           "teamA": "Team Faraz", "teamB": "Team Jawad",
 *           "scoreA": "74/3 (6 ov)", "scoreB": "70/5 (6 ov)",
 *           "result": "Team Faraz won by 4 runs",
 *           "details": { ...anything from the sheet... } }
 *       ]
 *     }
 *   ]
 * }
 *
 * Idempotent: re-running upserts by (league, season name) and player name /
 * nickname, so a corrected sheet can simply be re-imported. Raw rows are
 * preserved in sourceJson for audit.
 */
import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

interface LegacyPlayerRow {
  name: string;
  nickname?: string;
  stats: Partial<{
    matches: number; runs: number; ballsFaced: number; dismissals: number;
    fours: number; sixes: number; ballsBowled: number; oversBowled: number;
    runsConceded: number; wickets: number; maidens: number; catches: number;
    runOuts: number; stumpings: number; wins: number; losses: number; ties: number;
  }>;
  notes?: string;
}
interface LegacyMatchRow {
  title: string; date?: string; teamA?: string; teamB?: string;
  scoreA?: string; scoreB?: string; result?: string;
  details?: unknown; notes?: string;
}
interface LegacyFile {
  league: string;
  seasons: Array<{
    name: string; year: number; startDate?: string; endDate?: string;
    players: LegacyPlayerRow[]; matches?: LegacyMatchRow[];
  }>;
}

/** Find a player by nickname or full/first name; create if unseen. */
async function getOrCreatePlayer(row: LegacyPlayerRow) {
  const players = await prisma.player.findMany();
  const norm = (s: string) => s.trim().toLowerCase();
  const found = players.find(
    (p) =>
      (row.nickname && p.nickname && norm(p.nickname) === norm(row.nickname)) ||
      norm(`${p.firstName} ${p.lastName}`) === norm(row.name) ||
      (!row.name.includes(' ') && norm(p.firstName) === norm(row.name)),
  );
  if (found) return found;
  const [firstName, ...rest] = row.name.trim().split(/\s+/);
  return prisma.player.create({
    data: { firstName, lastName: rest.join(' ') || '-', nickname: row.nickname ?? null },
  });
}

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('Usage: npx tsx scripts/import-legacy.ts <legacy.json>');
  const data = JSON.parse(readFileSync(file, 'utf8')) as LegacyFile;

  const league = await prisma.league.upsert({
    where: { name: data.league },
    create: { name: data.league, description: 'Imported from historical spreadsheets' },
    update: {},
  });

  for (const s of data.seasons) {
    const season = await prisma.season.upsert({
      where: { leagueId_name: { leagueId: league.id, name: s.name } },
      create: {
        leagueId: league.id,
        name: s.name,
        year: s.year,
        startDate: s.startDate ? new Date(s.startDate) : null,
        endDate: s.endDate ? new Date(s.endDate) : null,
        isArchived: true,
      },
      update: { year: s.year },
    });

    for (const row of s.players) {
      const player = await getOrCreatePlayer(row);
      await prisma.registration.upsert({
        where: { seasonId_playerId: { seasonId: season.id, playerId: player.id } },
        create: { seasonId: season.id, playerId: player.id },
        update: {},
      });
      const st = row.stats;
      const ballsBowled = st.ballsBowled ?? (st.oversBowled != null ? Math.round(st.oversBowled * 6) : null);
      await prisma.legacySeasonStat.upsert({
        where: { seasonId_playerId: { seasonId: season.id, playerId: player.id } },
        create: {
          seasonId: season.id,
          playerId: player.id,
          matches: st.matches ?? 0,
          runs: st.runs ?? 0,
          ballsFaced: st.ballsFaced ?? null,
          dismissals: st.dismissals ?? null,
          fours: st.fours ?? null,
          sixes: st.sixes ?? null,
          ballsBowled,
          runsConceded: st.runsConceded ?? null,
          wickets: st.wickets ?? 0,
          maidens: st.maidens ?? null,
          catches: st.catches ?? null,
          runOuts: st.runOuts ?? null,
          stumpings: st.stumpings ?? null,
          wins: st.wins ?? null,
          losses: st.losses ?? null,
          ties: st.ties ?? null,
          notes: row.notes ?? null,
          sourceJson: JSON.stringify(row),
        },
        update: {
          matches: st.matches ?? 0,
          runs: st.runs ?? 0,
          ballsFaced: st.ballsFaced ?? null,
          dismissals: st.dismissals ?? null,
          fours: st.fours ?? null,
          sixes: st.sixes ?? null,
          ballsBowled,
          runsConceded: st.runsConceded ?? null,
          wickets: st.wickets ?? 0,
          maidens: st.maidens ?? null,
          catches: st.catches ?? null,
          runOuts: st.runOuts ?? null,
          stumpings: st.stumpings ?? null,
          wins: st.wins ?? null,
          losses: st.losses ?? null,
          ties: st.ties ?? null,
          notes: row.notes ?? null,
          sourceJson: JSON.stringify(row),
        },
      });
    }

    // Game profiles: wipe-and-reload per season keeps re-imports idempotent.
    if (s.matches?.length) {
      await prisma.legacyMatch.deleteMany({ where: { seasonId: season.id } });
      for (const m of s.matches) {
        await prisma.legacyMatch.create({
          data: {
            seasonId: season.id,
            playedAt: m.date ? new Date(m.date) : null,
            title: m.title,
            teamAName: m.teamA ?? null,
            teamBName: m.teamB ?? null,
            teamAScore: m.scoreA ?? null,
            teamBScore: m.scoreB ?? null,
            result: m.result ?? null,
            detailsJson: JSON.stringify(m.details ?? {}),
            notes: m.notes ?? null,
          },
        });
      }
    }
    console.log(`Imported ${s.name}: ${s.players.length} players, ${s.matches?.length ?? 0} games`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
