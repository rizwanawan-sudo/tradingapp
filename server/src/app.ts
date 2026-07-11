import cors from 'cors';
import express from 'express';
import { errorHandler } from './errors.js';
import { authRouter } from './routes/auth.js';
import { exportsRouter } from './routes/exports.js';
import { leaguesRouter } from './routes/leagues.js';
import { matchesRouter } from './routes/matches.js';
import { playersRouter } from './routes/players.js';
import { scoringRouter } from './routes/scoring.js';
import { seriesRouter } from './routes/series.js';
import { statsRouter } from './routes/stats.js';

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.use('/api/auth', authRouter);
  app.use('/api/leagues', leaguesRouter);
  app.use('/api/players', playersRouter);
  app.use('/api/series', seriesRouter);
  app.use('/api/matches', matchesRouter);
  app.use('/api/scoring', scoringRouter);
  app.use('/api/stats', statsRouter);
  app.use('/api/exports', exportsRouter);

  app.use(errorHandler);
  return app;
}
