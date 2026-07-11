/**
 * Rotation-fair selection suggester.
 *
 * For each registered player the algorithm considers:
 *  - availability for the series (hard filter for the suggested XI I);
 *  - how many series they have been selected for this season (fewer = higher
 *    priority);
 *  - whether they were available but passed over last series (bonus);
 *  - how long since they last played (tiebreaker).
 *
 * The output is a transparent, ordered suggestion. The admin ALWAYS has the
 * final word — overrides are recorded in SeriesSelection with reasons.
 */
import { prisma } from '../db.js';
import { notFound } from '../errors.js';

export interface SelectionCandidate {
  playerId: string;
  name: string;
  availability: 'AVAILABLE' | 'MAYBE' | 'UNAVAILABLE' | 'NO_RESPONSE';
  selectedCountThisSeason: number;
  missedLastSeries: boolean;
  lastSelectedSeriesNumber: number | null;
  score: number;
  suggested: boolean;
}

export async function suggestSelection(
  seriesId: string,
  squadSize = 12,
): Promise<SelectionCandidate[]> {
  const series = await prisma.series.findUnique({
    where: { id: seriesId },
    include: { season: true },
  });
  if (!series) throw notFound('Series');

  const registrations = await prisma.registration.findMany({
    where: { seasonId: series.seasonId },
    include: { player: true },
  });
  const availabilities = await prisma.availability.findMany({ where: { seriesId } });
  const availabilityByPlayer = new Map(availabilities.map((a) => [a.playerId, a.status]));

  // Selection history for earlier series in the same season
  const earlierSeries = await prisma.series.findMany({
    where: { seasonId: series.seasonId, number: { lt: series.number } },
    orderBy: { number: 'asc' },
    select: { id: true, number: true },
  });
  const earlierIds = earlierSeries.map((s) => s.id);
  const pastSelections = earlierIds.length
    ? await prisma.seriesSelection.findMany({ where: { seriesId: { in: earlierIds } } })
    : [];
  const lastSeries = earlierSeries[earlierSeries.length - 1] ?? null;

  const candidates: SelectionCandidate[] = registrations.map((reg) => {
    const availability =
      (availabilityByPlayer.get(reg.playerId) as SelectionCandidate['availability']) ??
      'NO_RESPONSE';
    const playerSelections = pastSelections.filter((s) => s.playerId === reg.playerId);
    const selectedCount = playerSelections.filter((s) => s.selected).length;
    const missedLastSeries = lastSeries
      ? playerSelections.some((s) => s.seriesId === lastSeries.id && !s.selected)
      : false;
    const lastSelected = playerSelections
      .filter((s) => s.selected)
      .map((s) => earlierSeries.find((e) => e.id === s.seriesId)?.number ?? 0)
      .reduce((m, n) => Math.max(m, n), 0);

    // Higher score = stronger claim to a spot.
    let score = 0;
    if (availability === 'AVAILABLE') score += 100;
    else if (availability === 'MAYBE') score += 40;
    score -= selectedCount * 10; // rotation: frequent picks yield to others
    if (missedLastSeries && availability !== 'UNAVAILABLE') score += 15;
    if (lastSelected > 0) score -= Math.max(0, 5 - (series.number - lastSelected));

    return {
      playerId: reg.playerId,
      name: `${reg.player.firstName} ${reg.player.lastName}`,
      availability,
      selectedCountThisSeason: selectedCount,
      missedLastSeries,
      lastSelectedSeriesNumber: lastSelected || null,
      score,
      suggested: false,
    };
  });

  candidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  candidates
    .filter((c) => c.availability === 'AVAILABLE' || c.availability === 'MAYBE')
    .slice(0, squadSize)
    .forEach((c) => (c.suggested = true));

  return candidates;
}
