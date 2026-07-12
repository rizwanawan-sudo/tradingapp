/**
 * Background sync: replays the offline outbox against the API in recorded
 * order. Ball events are batched per innings; innings2/complete ops are
 * replayed as idempotent API calls. Safe to call repeatedly — the server
 * skips events it has already stored.
 */
import type { BallEvent } from '@cricket/shared';
import { api } from './api.js';
import { db, type BundleBall, type MatchBundle, type OutboxOp } from './db.js';

/**
 * Merge synced events into the cached match bundle. Without this, an event
 * that leaves the outbox vanishes from the local view until the next full
 * refresh — and the next ball would reuse its sequence number, producing a
 * spurious server conflict. Must run BEFORE the outbox rows are deleted.
 */
async function mergeIntoCache(matchId: string, inningsId: string, events: BallEvent[]) {
  const cached = await db.matchCache.get(matchId);
  if (!cached) return;
  const innings = cached.bundle.innings.find((i) => i.id === inningsId);
  if (!innings) return;
  const known = new Set(innings.balls.map((b) => b.id));
  for (const e of events) {
    if (known.has(e.id)) continue;
    const ball: BundleBall = {
      id: e.id,
      inningsId: e.inningsId,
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
      scorerId: e.scorerId,
      clientCreatedAt: e.createdAt,
    };
    innings.balls.push(ball);
  }
  await db.matchCache.put(cached);
}

export interface SyncResult {
  pushed: number;
  conflicts: number;
  errors: string[];
}

let syncing = false;
const listeners = new Set<() => void>();

export function onSyncChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function notify() {
  listeners.forEach((fn) => fn());
}

export async function pendingCount(matchId?: string): Promise<number> {
  return matchId ? db.outbox.where({ matchId }).count() : db.outbox.count();
}

export async function refreshMatchCache(matchId: string): Promise<MatchBundle> {
  const bundle = await api<MatchBundle>(`/api/matches/${matchId}`);
  await db.matchCache.put({ id: matchId, bundle, cachedAt: new Date().toISOString() });
  notify();
  return bundle;
}

export async function syncOutbox(): Promise<SyncResult> {
  if (syncing || !navigator.onLine) return { pushed: 0, conflicts: 0, errors: [] };
  syncing = true;
  const result: SyncResult = { pushed: 0, conflicts: 0, errors: [] };
  try {
    const ops = await db.outbox.orderBy('opId').toArray();
    let i = 0;
    while (i < ops.length) {
      const op = ops[i];
      try {
        if (op.kind === 'event') {
          // Batch every consecutive event op for the same innings.
          const batch: OutboxOp[] = [];
          while (
            i < ops.length &&
            ops[i].kind === 'event' &&
            ops[i].inningsId === op.inningsId
          ) {
            batch.push(ops[i]);
            i++;
          }
          const response = await api<{
            accepted: string[];
            skipped: string[];
            conflicts: Array<{ id: string; reason: string }>;
          }>(`/api/scoring/innings/${op.inningsId}/events`, {
            method: 'POST',
            body: { events: batch.map((b) => b.payload as BallEvent) },
          });
          const settled = new Set([...response.accepted, ...response.skipped]);
          const conflictById = new Map(response.conflicts.map((c) => [c.id, c.reason]));
          // Merge into the cached bundle FIRST so the local view never loses
          // an event between outbox removal and the next server refresh.
          await mergeIntoCache(
            op.matchId,
            op.inningsId!,
            batch
              .map((b) => b.payload as BallEvent)
              .filter((e) => settled.has(e.id)),
          );
          for (const b of batch) {
            const event = b.payload as BallEvent;
            if (settled.has(event.id)) {
              await db.outbox.delete(b.opId!);
              result.pushed++;
            } else if (conflictById.has(event.id)) {
              await db.outbox.update(b.opId!, { lastError: conflictById.get(event.id)! });
              result.conflicts++;
            }
          }
        } else if (op.kind === 'innings2') {
          await api(`/api/matches/${op.matchId}/innings/next`, {
            method: 'POST',
            body: op.payload,
          });
          await db.outbox.delete(op.opId!);
          result.pushed++;
          i++;
        } else {
          await api(`/api/matches/${op.matchId}/complete`, { method: 'POST', body: {} });
          await db.outbox.delete(op.opId!);
          result.pushed++;
          i++;
        }
      } catch (err) {
        // Network failure or server rejection: stop here, keep order intact.
        const message = err instanceof Error ? err.message : 'Sync failed';
        result.errors.push(message);
        if (op.opId != null) await db.outbox.update(op.opId, { lastError: message });
        break;
      }
    }
  } finally {
    syncing = false;
    notify();
  }
  return result;
}

/** Start listening for connectivity and flush periodically. */
export function startSyncLoop() {
  window.addEventListener('online', () => void syncOutbox());
  setInterval(() => void syncOutbox(), 20_000);
}
