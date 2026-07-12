/**
 * Seed data: one league, one season, 22 registered players, a first series
 * with availability, a confirmed 12-player selection, two drafted teams and a
 * scheduled first match — plus demo accounts for every role.
 *
 * Demo logins (password for all: `password123`):
 *   admin@league.test   ADMIN
 *   scorer@league.test  SCORER
 *   imran@league.test   PLAYER (captain)
 *   viewer@league.test  VIEWER
 */
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

const FIRST = ['Imran', 'Asif', 'Bilal', 'Danish', 'Ehsan', 'Farhan', 'Gohar', 'Hamza', 'Irfan',
  'Junaid', 'Kamran', 'Liam', 'Majid', 'Nasir', 'Omar', 'Pete', 'Qasim', 'Raza', 'Sami',
  'Tariq', 'Usman', 'Waqas'];
const LAST = ['Khan', 'Ali', 'Ahmed', 'Shah', 'Malik', 'Hussain', 'Iqbal', 'Butt', 'Raja',
  'Chaudhry', 'Baig', 'Smith', 'Awan', 'Mirza', 'Farooq', 'Jones', 'Sheikh', 'Qureshi',
  'Dar', 'Javed', 'Gill', 'Anwar'];

async function main() {
  const passwordHash = await bcrypt.hash('password123', 10);

  // Players
  const players = [];
  for (let i = 0; i < 22; i++) {
    players.push(
      await prisma.player.create({
        data: {
          firstName: FIRST[i],
          lastName: LAST[i],
          battingStyle: i % 4 === 0 ? 'LEFT_HAND' : 'RIGHT_HAND',
          bowlingStyle: ['RIGHT_ARM_MEDIUM', 'RIGHT_ARM_OFF_SPIN', 'LEG_SPIN', 'LEFT_ARM_ORTHODOX'][i % 4],
        },
      }),
    );
  }

  // Users
  await prisma.user.create({
    data: { email: 'admin@league.test', passwordHash, name: 'League Admin', role: 'ADMIN' },
  });
  const scorerUser = await prisma.user.create({
    data: { email: 'scorer@league.test', passwordHash, name: 'Match Scorer', role: 'SCORER' },
  });
  await prisma.user.create({
    data: {
      email: 'imran@league.test',
      passwordHash,
      name: 'Imran Khan',
      role: 'PLAYER',
      playerId: players[0].id,
    },
  });
  await prisma.user.create({
    data: { email: 'viewer@league.test', passwordHash, name: 'League Viewer', role: 'VIEWER' },
  });

  // League & season
  const league = await prisma.league.create({
    data: {
      name: 'Sunday Friendly League',
      description: 'Weekly 6-a-side friendly cricket',
      rulesJson: JSON.stringify({
        oversPerInnings: 6,
        playersPerSide: 6,
        squadSize: 12,
        gamesPerSeries: 3,
        lastManStands: true,
        legWarningsBeforeOut: 1, // LBW appeals and roof hits pool together
        wallScoring: { oneRunWall: true, twoRunWall: true, roofRunsWithLeg: 2 },
        strikeInference: 'BY_SCORE_TYPE', // walls keep strike; odd ran runs cross
      }),
    },
  });
  const season = await prisma.season.create({
    data: {
      leagueId: league.id,
      name: 'Summer 2026',
      year: 2026,
      startDate: new Date('2026-05-01'),
      endDate: new Date('2026-09-30'),
    },
  });
  for (const p of players) {
    await prisma.registration.create({ data: { seasonId: season.id, playerId: p.id } });
  }

  // Series 1 with availability + selection
  const series = await prisma.series.create({
    data: {
      seasonId: season.id,
      number: 1,
      name: 'Series 1',
      startDate: new Date('2026-07-12'),
      status: 'DRAFT',
    },
  });
  for (let i = 0; i < players.length; i++) {
    await prisma.availability.create({
      data: {
        seriesId: series.id,
        playerId: players[i].id,
        status: i < 14 ? 'AVAILABLE' : i < 17 ? 'MAYBE' : 'UNAVAILABLE',
      },
    });
  }
  const selectedPlayers = players.slice(0, 12);
  for (let i = 0; i < players.length; i++) {
    await prisma.seriesSelection.create({
      data: {
        seriesId: series.id,
        playerId: players[i].id,
        selected: i < 12,
        reason: i < 12 ? null : i < 14 ? 'Rotation — priority next series' : 'Not available',
      },
    });
  }

  // Teams: captains are players[0] and players[1]; snake draft of the rest.
  const teamA = await prisma.team.create({
    data: { seriesId: series.id, name: 'Team Imran', captainId: players[0].id },
  });
  const teamB = await prisma.team.create({
    data: { seriesId: series.id, name: 'Team Asif', captainId: players[1].id },
  });
  await prisma.teamMember.create({ data: { teamId: teamA.id, playerId: players[0].id } });
  await prisma.teamMember.create({ data: { teamId: teamB.id, playerId: players[1].id } });

  const pool = selectedPlayers.slice(2);
  const order = [teamA, teamB, teamB, teamA, teamA, teamB, teamB, teamA, teamA, teamB];
  for (let i = 0; i < pool.length; i++) {
    const team = order[i];
    await prisma.draftPick.create({
      data: {
        seriesId: series.id,
        teamId: team.id,
        playerId: pool[i].id,
        pickNumber: i + 1,
        suggested: true,
      },
    });
    await prisma.teamMember.create({ data: { teamId: team.id, playerId: pool[i].id } });
  }

  // Game 1, ready to score: 6 overs, powerplays designated, scorer assigned.
  await prisma.match.create({
    data: {
      seriesId: series.id,
      number: 1,
      teamAId: teamA.id,
      teamBId: teamB.id,
      oversPerInnings: 6,
      playersPerSide: 6,
      battingPowerplayOver: 2,
      bowlingPowerplayOver: 5,
      scorerId: scorerUser.id,
      scheduledAt: new Date('2026-07-12T10:00:00Z'),
    },
  });

  console.log('Seeded: 22 players, 4 users, league/season/series, teams drafted, match 1 ready.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
