import {
  DEFAULT_RANKING_CONFIG,
  computeRankings,
  type PlayerRanking,
  type RankingConfig,
  type RankingScope,
} from '@cricket/shared';
import { prisma } from '../db.js';
import { buildAggregates, type AggregateScope } from './aggregates.js';

export async function activeRankingConfig(): Promise<RankingConfig> {
  const record = await prisma.rankingConfigRecord.findFirst({ where: { isActive: true } });
  if (!record) return DEFAULT_RANKING_CONFIG;
  return JSON.parse(record.configJson) as RankingConfig;
}

export async function computeRankingsForScope(scope: AggregateScope): Promise<PlayerRanking[]> {
  const [aggregates, config] = await Promise.all([buildAggregates(scope), activeRankingConfig()]);
  return computeRankings(aggregates, config);
}

/** Compute and persist a point-in-time ranking snapshot. */
export async function snapshotRankings(
  scope: RankingScope,
  scopeId: string,
  aggregateScope: AggregateScope,
  leagueId: string | null,
): Promise<PlayerRanking[]> {
  const config = await activeRankingConfig();
  const rankings = computeRankings(await buildAggregates(aggregateScope), config);
  await prisma.rankingSnapshot.create({
    data: {
      scope,
      scopeId,
      leagueId,
      configName: config.name,
      dataJson: JSON.stringify(rankings),
    },
  });
  return rankings;
}
