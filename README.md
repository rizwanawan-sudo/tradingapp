# 🏏 Cricket League — management & live scoring

A mobile-first Progressive Web App for running friendly cricket leagues:
player registration, weekly availability, fair squad selection, captain
drafts, **offline-capable ball-by-ball live scoring**, and analytics built on
an immutable event store.

## Monorepo layout

| Package | What it is |
|---|---|
| `shared/` | `@cricket/shared` — domain types, the **event-sourced scoring engine**, and the **configurable ranking engine**. Pure TypeScript, runs identically on the phone and the server. |
| `server/` | Express + Prisma REST API: auth, league/season/series management, selection fairness, draft, idempotent scoring sync, statistics, CSV exports, audit log. |
| `web/` | React + Vite PWA: admin screens, availability, draft board, one-handed live scoring with undo/edit, scorecards, leaderboards. Offline via IndexedDB outbox + service worker. |

## Core architecture: everything derives from ball events

`BallDelivery` is an **append-only event store**. A delivery is never
updated or deleted:

- every ball is an event with a client-generated UUID and `(sequence, revision)` coordinates;
- **undo** appends a new revision with `voided: true`;
- **corrections** append a higher revision of the same sequence;
- replay keeps the highest revision per sequence and skips voided ones.

Scores, scorecards, bowling figures, statistics, leaderboards and rankings
are all **computed by replaying events** through `shared/src/scoring.ts` —
there is no manually maintained total anywhere, so the data can never drift
and the full audit trail is free. `Over` summaries and `PlayerStatistics`
are derived views of this stream (deliberately not tables); captain
decisions are stored via `Team.captainId` + the ordered `DraftPick` rows.

Offline sync is a natural consequence: the phone queues events in an
IndexedDB outbox and replays them to `POST /api/scoring/innings/:id/events`,
which skips already-stored IDs (idempotent) and rejects coordinate
conflicts so the client can rebase. A scorer can download a match, lose
signal at the toss, score the entire match — both innings and completion —
and sync hours later.

## League rules implemented

- 6-a-side, 6 overs, 3 games per weekly series (all configurable per match/season).
- **Wall scoring with automatic strike inference**: the scorer records the
  TYPE of score — a 1-run wall, a 2-run wall, runs actually run, or a
  combination — and the app infers the change of ends itself. Wall runs never
  change strike; an odd number of ran runs means the batters crossed; even
  ran runs (e.g. 2) keep strike; boundaries keep strike. So *1 wall* = keep,
  *2 wall* = keep, *1 wall + 1 run* = cross, *2 wall + 1 run* = 3 runs with a
  cross. End-of-over rotation is automatic. Every ball stores the
  wall/ran breakdown for analytics, and any ball's strike can be corrected
  afterwards. The same parity rule drives extras (byes, leg-byes, wide runs).
- **Two-strike leg rule (LBW + roof pooled)**: an LBW appeal or a roof hit
  both count as a “leg”. The first leg against a batter is a warning; the
  second leg of *either* kind is out (recorded as LBW or ROOF, bowler
  credited). A roof leg can also award 2 runs alongside the warning. Leg
  counts show on the scoring screen and scorecard.
- **Last man stands**: once 5 batters are out, the last batter carries on
  alone and keeps strike no matter what — no crossing on runs and no
  end-of-over rotation — until all out, overs run out, or the target falls.
- **Bowling limits**: everyone bowls one over; a second over is allowed only
  as an injury replacement and only as the final over; no consecutive overs.
  Enforced in the bowler picker, offline included.
- One designated batting powerplay over and one bowling powerplay over per
  match, captured separately for analytics.
- Standard extras: wides/no-balls (+1, not legal balls, unlimited), byes/leg-byes.

## Rankings (framework, intentionally not final)

`shared/src/ranking.ts` scores four categories — batting 30 / bowling 30 /
performance 30 / fielding 10 — each built from weighted, min-max-normalized
metrics (`runs`, `battingAverage`, `strikeRate`, `consistency`, `economy`,
`winPct`, …). **Weights, metrics and qualification thresholds live in a JSON
config stored in the database** (`PUT /api/stats/ranking-config`), so formulas
can be tuned without code changes. Snapshots can be frozen per match, series,
season, or career (`POST /api/stats/rankings/snapshot`).

## Getting started

```bash
npm install
npm run build -w shared

# server
cp server/.env.example server/.env
npm run db:migrate:dev -w server     # creates SQLite dev.db
npm run db:seed -w server            # demo league, 22 players, drafted series
npm run dev:server                   # API on :4000

# web (second terminal)
npm run dev:web                      # Vite dev server, proxies /api → :4000
```

Demo logins (all `password123`): `admin@league.test` (ADMIN),
`scorer@league.test` (SCORER), `imran@league.test` (PLAYER, captain),
`viewer@league.test` (VIEWER).

### Tests

```bash
npm test          # shared engine unit tests + server API integration tests
```

- `shared/test/scoring.test.ts` — strike rotation, extras, two-strike LBW,
  wickets/all-out/last-man-stands, target chase, undo/edit/out-of-order sync
  replay, bowling eligibility, maidens, powerplays.
- `shared/test/ranking.test.ts` — weight configurability, inverted metrics,
  qualification thresholds.
- `server/test/api.test.ts` — full flow: auth/roles → league → season →
  availability → fairness suggestion → selection → draft → toss → scoring
  (idempotent retries, conflicts, undo) → derived stats/rankings → CSV.

### Production

- **Database**: switch `server/prisma/schema.prisma` datasource to
  `postgresql`, set `DATABASE_URL`, regenerate migrations
  (`npx prisma migrate dev`). The schema is portable; enum-like fields are
  strings validated with Zod.
- **Server**: `npm run build -w server && npm run start -w server`
  (set `JWT_SECRET`, `PORT`). Any Node host (Fly.io, Render, Railway).
- **Web**: `npm run build -w web` → static `web/dist/` for any CDN; serve
  under the same origin as the API or set a proxy for `/api`.

## Role model

| | ADMIN | SCORER | PLAYER | VIEWER |
|---|---|---|---|---|
| Manage leagues/seasons/players | ✅ | | | |
| Fair-selection + overrides, captains | ✅ | | | |
| Score matches / undo / correct | ✅ | assigned matches | | |
| Edit completed (historical) games | ✅ | | | |
| Submit own availability, draft as captain, edit profile | ✅ | | ✅ | |
| View matches, stats, leaderboards | ✅ | ✅ | ✅ | ✅ |

Every mutation is written to `AuditLog`; ball history keeps every revision
with scorer identity and timestamps.

## API surface (summary)

`POST /api/auth/login` · `POST /api/auth/users` ·
`GET|POST /api/leagues` · `POST /api/leagues/:id/seasons` ·
`POST /api/leagues/seasons/:id/registrations` ·
`GET|POST /api/players` · `GET /api/players/:id/profile` ·
`POST /api/series` · `PUT /api/series/:id/availability` ·
`GET /api/series/:id/selection/suggest` · `POST /api/series/:id/selection/confirm` ·
`POST /api/series/:id/teams` · `GET /api/series/:id/draft/pool` · `POST /api/series/:id/draft/picks` ·
`POST /api/matches` · `POST /api/matches/:id/start` · `POST /api/matches/:id/innings/next` ·
`POST /api/matches/:id/complete` · `GET /api/matches/:id/state` ·
`POST /api/scoring/innings/:id/events` · `POST /api/scoring/innings/:id/undo` ·
`GET /api/scoring/innings/:id/history` · `GET /api/scoring/innings/:id/bowler-check/:bowlerId` ·
`GET /api/stats/aggregates|rankings|standings` · `PUT /api/stats/ranking-config` ·
`GET /api/exports/stats.csv` · `GET /api/exports/matches/:id/balls.csv`
