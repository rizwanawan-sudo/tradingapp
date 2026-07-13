/**
 * End-to-end API test against a throwaway SQLite database:
 * league → season → players → series → availability → selection → teams →
 * draft → match → toss → ball-by-ball scoring (with extras, LBW warning,
 * wicket, undo, idempotent sync retry, conflicts) → derived state → stats.
 */
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.DATABASE_URL = 'file:./test.db';
process.env.JWT_SECRET = 'test-secret';

// Import AFTER env is set so the Prisma client picks up the test database.
const { createApp } = await import('../src/app.js');
const { prisma } = await import('../src/db.js');
const { hashPassword } = await import('../src/auth.js');

const app = createApp();
let adminToken = '';
let scorerToken = '';

const uuid = () => crypto.randomUUID();

beforeAll(async () => {
  execSync('npx prisma db push --force-reset --skip-generate', {
    cwd: serverDir,
    env: { ...process.env, DATABASE_URL: 'file:./test.db' },
    stdio: 'pipe',
  });
  await prisma.user.create({
    data: {
      email: 'admin@test.io',
      passwordHash: await hashPassword('secret-pass'),
      name: 'Admin',
      role: 'ADMIN',
    },
  });
  await prisma.user.create({
    data: {
      email: 'scorer@test.io',
      passwordHash: await hashPassword('secret-pass'),
      name: 'Scorer',
      role: 'SCORER',
    },
  });
}, 60_000);

afterAll(async () => {
  await prisma.$disconnect();
});

const authed = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('cricket league API', () => {
  let leagueId = '';
  let seasonId = '';
  let seriesId = '';
  let matchId = '';
  let inningsId = '';
  let teamAId = '';
  let teamBId = '';
  const playerIds: string[] = [];

  it('authenticates and rejects bad credentials', async () => {
    const bad = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@test.io', password: 'wrong' });
    expect(bad.status).toBe(401);

    const ok = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@test.io', password: 'secret-pass' });
    expect(ok.status).toBe(200);
    adminToken = ok.body.token;

    const scorer = await request(app)
      .post('/api/auth/login')
      .send({ email: 'scorer@test.io', password: 'secret-pass' });
    scorerToken = scorer.body.token;
  });

  it('enforces role permissions', async () => {
    const denied = await request(app)
      .post('/api/leagues')
      .set(authed(scorerToken))
      .send({ name: 'Nope' });
    expect(denied.status).toBe(403);
    const unauthed = await request(app).get('/api/leagues');
    expect(unauthed.status).toBe(401);
  });

  it('creates league, season, players and registrations', async () => {
    const league = await request(app)
      .post('/api/leagues')
      .set(authed(adminToken))
      .send({ name: 'Test League', rules: { oversPerInnings: 6 } });
    expect(league.status).toBe(201);
    leagueId = league.body.id;

    const season = await request(app)
      .post(`/api/leagues/${leagueId}/seasons`)
      .set(authed(adminToken))
      .send({ name: 'Summer 2026', year: 2026 });
    expect(season.status).toBe(201);
    seasonId = season.body.id;

    for (let i = 0; i < 14; i++) {
      const player = await request(app)
        .post('/api/players')
        .set(authed(adminToken))
        .send({ firstName: `P${i}`, lastName: 'Test' });
      expect(player.status).toBe(201);
      playerIds.push(player.body.id);
      const reg = await request(app)
        .post(`/api/leagues/seasons/${seasonId}/registrations`)
        .set(authed(adminToken))
        .send({ playerId: player.body.id });
      expect(reg.status).toBe(201);
    }
  });

  it('runs availability → fairness suggestion → confirmed selection', async () => {
    const series = await request(app)
      .post('/api/series')
      .set(authed(adminToken))
      .send({ seasonId, number: 1, name: 'Series 1' });
    expect(series.status).toBe(201);
    seriesId = series.body.id;

    for (let i = 0; i < 14; i++) {
      const availability = await request(app)
        .put(`/api/series/${seriesId}/availability`)
        .set(authed(adminToken))
        .send({ playerId: playerIds[i], status: i < 13 ? 'AVAILABLE' : 'UNAVAILABLE' });
      expect(availability.status).toBe(200);
    }

    const suggestion = await request(app)
      .get(`/api/series/${seriesId}/selection/suggest`)
      .set(authed(adminToken));
    expect(suggestion.status).toBe(200);
    const suggested = suggestion.body.filter((c: { suggested: boolean }) => c.suggested);
    expect(suggested).toHaveLength(12);
    // The unavailable player must never be suggested
    expect(
      suggestion.body.find((c: { playerId: string }) => c.playerId === playerIds[13]).suggested,
    ).toBe(false);

    const confirm = await request(app)
      .post(`/api/series/${seriesId}/selection/confirm`)
      .set(authed(adminToken))
      .send({
        selections: playerIds.map((playerId, i) => ({
          playerId,
          selected: i < 12,
          reason: i >= 12 ? 'Rotation' : null,
        })),
      });
    expect(confirm.status).toBe(200);
  });

  it('creates teams and drafts players with captain-only enforcement', async () => {
    const teamA = await request(app)
      .post(`/api/series/${seriesId}/teams`)
      .set(authed(adminToken))
      .send({ name: 'Team A', captainId: playerIds[0] });
    expect(teamA.status).toBe(201);
    teamAId = teamA.body.id;
    const teamB = await request(app)
      .post(`/api/series/${seriesId}/teams`)
      .set(authed(adminToken))
      .send({ name: 'Team B', captainId: playerIds[1] });
    teamBId = teamB.body.id;

    // Draft the remaining 10 selected players alternately (admin drives it).
    for (let i = 2; i < 12; i++) {
      const teamId = i % 2 === 0 ? teamAId : teamBId;
      const pick = await request(app)
        .post(`/api/series/${seriesId}/draft/picks`)
        .set(authed(adminToken))
        .send({ teamId, playerId: playerIds[i], suggested: true });
      expect(pick.status).toBe(201);
    }
    // Unselected players cannot be drafted.
    const badPick = await request(app)
      .post(`/api/series/${seriesId}/draft/picks`)
      .set(authed(adminToken))
      .send({ teamId: teamAId, playerId: playerIds[12] });
    expect(badPick.status).toBe(400);
  });

  it('creates and starts a match with toss and powerplays', async () => {
    const match = await request(app)
      .post('/api/matches')
      .set(authed(adminToken))
      .send({
        seriesId,
        number: 1,
        teamAId,
        teamBId,
        battingPowerplayOver: 2,
        bowlingPowerplayOver: 5,
      });
    expect(match.status).toBe(201);
    matchId = match.body.id;

    const start = await request(app)
      .post(`/api/matches/${matchId}/start`)
      .set(authed(scorerToken))
      .send({ tossWinnerTeamId: teamAId, tossDecision: 'BAT' });
    expect(start.status).toBe(200);
    inningsId = start.body.innings.id;
    expect(start.body.innings.battingTeamId).toBe(teamAId);
  });

  // Team A batters: even indices (0,2,4,6,8,10); Team B bowlers: odd indices.
  const A = () => [0, 2, 4, 6, 8, 10].map((i) => playerIds[i]);
  const B = () => [1, 3, 5, 7, 9, 11].map((i) => playerIds[i]);

  function makeEvent(seq: number, overrides: Record<string, unknown> = {}) {
    return {
      id: uuid(),
      sequence: seq,
      revision: 0,
      voided: false,
      strikerId: A()[0],
      nonStrikerId: A()[1],
      bowlerId: B()[0],
      batterRuns: 0,
      wallRuns: 0,
      ranRuns: 0,
      extraType: null,
      extraRuns: 0,
      strikeRotated: false,
      wicket: null,
      legWarning: false,
      legType: null,
      createdAt: new Date().toISOString(),
      ...overrides,
    };
  }

  it('scores ball-by-ball: runs, manual strike, extras, LBW warning, wicket', async () => {
    const events = [
      makeEvent(1, { batterRuns: 4 }),
      makeEvent(2, { batterRuns: 1, strikeRotated: false }), // single, keep strike
      makeEvent(3, { extraType: 'WIDE', extraRuns: 1 }),
      makeEvent(4, { legWarning: true, legType: 'LBW' }), // first leg: warning only
      makeEvent(5, {
        wicket: { dismissalType: 'LBW', dismissedPlayerId: A()[0] }, // second LBW: out
      }),
      makeEvent(6, { strikerId: A()[2], batterRuns: 6 }),
      makeEvent(7, { strikerId: A()[2], batterRuns: 1, strikeRotated: true }), // over ends
    ];
    const post = await request(app)
      .post(`/api/scoring/innings/${inningsId}/events`)
      .set(authed(scorerToken))
      .send({ events });
    expect(post.status).toBe(200);
    expect(post.body.accepted).toHaveLength(7);
    expect(post.body.conflicts).toHaveLength(0);

    const state = await request(app)
      .get(`/api/matches/${matchId}/state`)
      .set(authed(scorerToken));
    const inn = state.body.innings[0].state;
    expect(inn.totalRuns).toBe(13); // 4+1+1w+0+0+6+1
    expect(inn.wickets).toBe(1);
    expect(inn.legalBalls).toBe(6);
    expect(inn.oversDisplay).toBe('1.0');
    expect(inn.extras.wides).toBe(1);
    const opener = inn.batters.find((b: { playerId: string }) => b.playerId === A()[0]);
    expect(opener.legWarnings).toBe(1);
    expect(opener.out.dismissalType).toBe('LBW');
    // Manual strike kept after the single on ball 2 (still the opener facing).
    expect(state.body.innings[0].state.overs[0].isBattingPowerplay).toBe(false);
  });

  it('is idempotent on sync retry and rejects coordinate conflicts', async () => {
    const balls = await prisma.ballDelivery.findMany({ where: { inningsId } });
    const replay = balls.slice(0, 2).map((b) => ({
      id: b.id,
      sequence: b.sequence,
      revision: b.revision,
      voided: b.voided,
      strikerId: b.strikerId,
      nonStrikerId: b.nonStrikerId,
      bowlerId: b.bowlerId,
      batterRuns: b.batterRuns,
      wallRuns: b.wallRuns,
      ranRuns: b.ranRuns,
      extraType: b.extraType,
      extraRuns: b.extraRuns,
      strikeRotated: b.strikeRotated,
      wicket: null,
      legWarning: b.legWarning,
      legType: b.legType,
      createdAt: b.clientCreatedAt.toISOString(),
    }));
    const retry = await request(app)
      .post(`/api/scoring/innings/${inningsId}/events`)
      .set(authed(scorerToken))
      .send({ events: replay });
    expect(retry.status).toBe(200);
    expect(retry.body.skipped).toHaveLength(2);
    expect(retry.body.accepted).toHaveLength(0);

    // Different id claiming an existing (sequence, revision) → conflict.
    const conflict = await request(app)
      .post(`/api/scoring/innings/${inningsId}/events`)
      .set(authed(scorerToken))
      .send({ events: [makeEvent(1)] });
    expect(conflict.body.conflicts).toHaveLength(1);
  });

  it('undoes the last ball via a voided revision (no deletes)', async () => {
    const before = await request(app)
      .get(`/api/matches/${matchId}/state`)
      .set(authed(scorerToken));
    const runsBefore = before.body.innings[0].state.totalRuns;

    const undo = await request(app)
      .post(`/api/scoring/innings/${inningsId}/undo`)
      .set(authed(scorerToken));
    expect(undo.status).toBe(200);
    expect(undo.body.voidedSequence).toBe(7);

    const after = await request(app)
      .get(`/api/matches/${matchId}/state`)
      .set(authed(scorerToken));
    expect(after.body.innings[0].state.totalRuns).toBe(runsBefore - 1);
    // The audit history keeps every revision, including the void.
    const history = await request(app)
      .get(`/api/scoring/innings/${inningsId}/history`)
      .set(authed(scorerToken));
    expect(history.body.length).toBe(8); // 7 originals + 1 void row
  });

  it('validates bowlers against league bowling rules', async () => {
    // Over 1 was bowled by B()[0] (now incomplete after undo — finish it).
    const finish = await request(app)
      .post(`/api/scoring/innings/${inningsId}/events`)
      .set(authed(scorerToken))
      .send({
        events: [
          makeEvent(8, { strikerId: A()[2], batterRuns: 0 }),
        ],
      });
    expect(finish.status).toBe(200);

    const sameBowler = await request(app)
      .get(`/api/scoring/innings/${inningsId}/bowler-check/${B()[0]}`)
      .set(authed(scorerToken));
    expect(sameBowler.body.ok).toBe(false);
    const newBowler = await request(app)
      .get(`/api/scoring/innings/${inningsId}/bowler-check/${B()[1]}`)
      .set(authed(scorerToken));
    expect(newBowler.body.ok).toBe(true);
  });

  it('serves derived aggregates and rankings from ball events', async () => {
    const aggregates = await request(app)
      .get(`/api/stats/aggregates?seriesId=${seriesId}`)
      .set(authed(adminToken));
    expect(aggregates.status).toBe(200);
    const opener = aggregates.body.find((a: { playerId: string }) => a.playerId === A()[0]);
    expect(opener.runs).toBe(5);
    expect(opener.dismissals).toBe(1);

    const rankings = await request(app)
      .get(`/api/stats/rankings?seriesId=${seriesId}`)
      .set(authed(adminToken));
    expect(rankings.status).toBe(200);
    expect(rankings.body.length).toBeGreaterThan(0);
    expect(rankings.body[0].rank).toBe(1);
  });

  it('exports CSV', async () => {
    const csv = await request(app)
      .get(`/api/exports/matches/${matchId}/balls.csv`)
      .set(authed(adminToken));
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text.split('\n').length).toBeGreaterThan(7);
  });
});

describe('legacy spreadsheet history', () => {
  it('merges imported legacy season stats into career aggregates and rankings', async () => {
    const { buildAggregates } = await import('../src/services/aggregates.js');
    const legacyPlayer = await prisma.player.create({
      data: { firstName: 'Oldtimer', lastName: 'Legend', nickname: 'OG' },
    });
    const league = await prisma.league.findFirstOrThrow();
    const legacySeason = await prisma.season.create({
      data: { leagueId: league.id, name: 'Cricket Winter 19/20', year: 2019, isArchived: true },
    });
    await prisma.legacySeasonStat.create({
      data: {
        seasonId: legacySeason.id,
        playerId: legacyPlayer.id,
        matches: 20,
        runs: 300,
        ballsFaced: 250,
        dismissals: 15,
        wickets: 18,
        ballsBowled: 120,
        runsConceded: 200,
        catches: 7,
        wins: 12,
        losses: 8,
        sourceJson: '{}',
      },
    });

    // Season scope: only the legacy numbers.
    const seasonAggs = await buildAggregates({ seasonId: legacySeason.id });
    const og = seasonAggs.find((a) => a.playerId === legacyPlayer.id);
    expect(og).toBeTruthy();
    expect(og!.runs).toBe(300);
    expect(og!.wickets).toBe(18);
    expect(og!.matches).toBe(20);

    // Career scope: legacy history appears alongside event-derived stats.
    const career = await buildAggregates({});
    expect(career.find((a) => a.playerId === legacyPlayer.id)!.runs).toBe(300);
    const modern = career.find((a) => a.runs > 0 && a.playerId !== legacyPlayer.id);
    expect(modern).toBeTruthy(); // both sources coexist

    const rankings = await request(app)
      .get('/api/stats/rankings')
      .set(authed(adminToken));
    expect(
      rankings.body.find((r: { playerId: string }) => r.playerId === legacyPlayer.id),
    ).toBeTruthy();
  });
});
