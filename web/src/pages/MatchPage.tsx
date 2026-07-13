import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  bowlerEligibilityForNextOver,
  buildBatScore,
  computeInningsState,
  extrasRotation,
  generateCommentary,
  latestRevisionFor,
  nextSequence,
  type BallEvent,
  type DismissalType,
  type InningsState,
} from '@cricket/shared';
import { useAuth } from '../auth.js';
import {
  bundleBallToEvent,
  db,
  type BundleInnings,
  type BundleTeam,
  type MatchBundle,
} from '../db.js';
import { api } from '../api.js';
import { onSyncChange, refreshMatchCache, syncOutbox } from '../sync.js';
import { ScorePad, type PadAction } from '../components/ScorePad.js';
import { Scorecard } from '../components/Scorecard.js';
import { Sheet } from '../components/Sheet.js';

type SheetState =
  | { type: 'none' }
  | { type: 'runs' } // wall + ran combinations
  | { type: 'extras' } // all extras variants in one sheet
  | { type: 'wicket' }
  | { type: 'leg' } // LBW appeal / roof
  | { type: 'edit'; sequence: number };

const uuid = () => crypto.randomUUID();

export function MatchPage() {
  const { matchId } = useParams();
  const { user, canScore } = useAuth();
  const [bundle, setBundle] = useState<MatchBundle | null>(null);
  const [outboxEvents, setOutboxEvents] = useState<BallEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'live' | 'feed' | 'card' | 'history'>('live');
  const [sheet, setSheet] = useState<SheetState>({ type: 'none' });
  // Scorer choices the event stream can't know yet:
  const [pendingStriker, setPendingStriker] = useState<string | null>(null);
  const [pendingNonStriker, setPendingNonStriker] = useState<string | null>(null);
  const [pendingBowler, setPendingBowler] = useState<string | null>(null);
  // Toss form
  const [tossWinner, setTossWinner] = useState('');
  const [tossDecision, setTossDecision] = useState<'BAT' | 'BOWL'>('BAT');
  const [batPP, setBatPP] = useState(2);
  const [bowlPP, setBowlPP] = useState(5);

  const loadLocal = useCallback(async () => {
    const cached = await db.matchCache.get(matchId!);
    if (cached) setBundle(cached.bundle);
    const ops = await db.outbox.where({ matchId: matchId! }).toArray();
    setOutboxEvents(
      ops.filter((o) => o.kind === 'event').map((o) => o.payload as BallEvent),
    );
  }, [matchId]);

  useEffect(() => {
    void loadLocal();
    // Try fresh data; fall back silently to cache when offline.
    refreshMatchCache(matchId!)
      .then(() => loadLocal())
      .catch(() => undefined);
    return onSyncChange(() => void loadLocal());
  }, [matchId, loadLocal]);

  // ---- Derived state --------------------------------------------------------
  const players = useMemo(() => {
    const map = new Map<string, string>();
    for (const team of [bundle?.teamA, bundle?.teamB]) {
      for (const m of team?.members ?? []) {
        map.set(m.playerId, `${m.player.firstName} ${m.player.lastName}`);
      }
    }
    return map;
  }, [bundle]);
  const nameOf = useCallback((id: string) => players.get(id) ?? '?', [players]);

  const inningsList = useMemo(() => {
    if (!bundle) return [] as Array<{ innings: BundleInnings; state: InningsState; events: BallEvent[] }>;
    let firstTotal: number | null = null;
    return bundle.innings
      .slice()
      .sort((a, b) => a.number - b.number)
      .map((inn) => {
        const events = [
          ...inn.balls.map(bundleBallToEvent),
          ...outboxEvents.filter((e) => e.inningsId === inn.id),
        ];
        const target = inn.number === 2 && firstTotal != null ? firstTotal + 1 : inn.target;
        const state = computeInningsState(events, {
          oversPerInnings: bundle.oversPerInnings,
          playersPerSide: bundle.playersPerSide,
          lastManStands: bundle.lastManStands,
          battingPowerplayOver: bundle.battingPowerplayOver,
          bowlingPowerplayOver: bundle.bowlingPowerplayOver,
          target,
        });
        if (inn.number === 1) firstTotal = state.totalRuns;
        return { innings: inn, state, events };
      });
  }, [bundle, outboxEvents]);

  const current = inningsList.find((i) => !i.state.inningsComplete) ?? inningsList[inningsList.length - 1];
  const battingTeam: BundleTeam | null =
    current && bundle ? (current.innings.battingTeamId === bundle.teamA.id ? bundle.teamA : bundle.teamB) : null;
  const bowlingTeam: BundleTeam | null =
    current && bundle ? (current.innings.bowlingTeamId === bundle.teamA.id ? bundle.teamA : bundle.teamB) : null;

  // Last-man phase: 5 wickets down, the survivor bats alone and keeps strike.
  const lastManIn =
    !!current &&
    !!bundle &&
    bundle.lastManStands &&
    current.state.wickets >= bundle.playersPerSide - 1;
  const strikerId = current?.state.strikerId ?? pendingStriker;
  const nonStrikerId = lastManIn ? null : (current?.state.nonStrikerId ?? pendingNonStriker);
  const bowlerId = current?.state.overComplete ? pendingBowler : (current?.state.currentBowlerId ?? pendingBowler);
  const needBatters =
    !!current && !current.state.inningsComplete && (!strikerId || (!nonStrikerId && !lastManIn));
  const needBowler = !!current && !current.state.inningsComplete && !needBatters && !bowlerId;
  const readyToScore =
    !!current &&
    !current.state.inningsComplete &&
    !!strikerId &&
    (!!nonStrikerId || lastManIn) &&
    !!bowlerId;

  // ---- Actions --------------------------------------------------------------
  async function appendEvent(partial: Partial<BallEvent>) {
    if (!current || !strikerId || !bowlerId || !user) return;
    if (!nonStrikerId && !lastManIn) return;
    const event: BallEvent = {
      id: uuid(),
      inningsId: current.innings.id,
      sequence: nextSequence(current.events),
      revision: 0,
      voided: false,
      strikerId,
      // Solo batter: the event carries the striker at both ends.
      nonStrikerId: nonStrikerId ?? strikerId,
      bowlerId,
      batterRuns: 0,
      wallRuns: 0,
      ranRuns: 0,
      extraType: null,
      extraRuns: 0,
      strikeRotated: false,
      wicket: null,
      legWarning: false,
      legType: null,
      scorerId: user.id,
      createdAt: new Date().toISOString(),
      ...partial,
    };
    await db.outbox.add({
      matchId: matchId!,
      kind: 'event',
      payload: event,
      inningsId: current.innings.id,
      createdAt: event.createdAt,
      lastError: null,
    });
    // Consume one-shot picks; the engine derives everything else from events.
    setPendingStriker(null);
    setPendingNonStriker(null);
    if (current.state.overComplete) setPendingBowler(null);
    await loadLocal();
    void syncOutbox();
  }

  async function undoLast() {
    if (!current || !user) return;
    const last = current.state.deliveries[current.state.deliveries.length - 1];
    if (!last) return;
    const latest = latestRevisionFor(current.events, last.sequence)!;
    const voidEvent: BallEvent = {
      ...latest,
      id: uuid(),
      revision: latest.revision + 1,
      voided: true,
      scorerId: user.id,
      createdAt: new Date().toISOString(),
    };
    await db.outbox.add({
      matchId: matchId!,
      kind: 'event',
      payload: voidEvent,
      inningsId: current.innings.id,
      createdAt: voidEvent.createdAt,
      lastError: null,
    });
    setPendingBowler(null);
    await loadLocal();
    void syncOutbox();
  }

  async function editBall(sequence: number, changes: Partial<BallEvent>) {
    if (!current || !user) return;
    const latest = latestRevisionFor(current.events, sequence);
    if (!latest) return;
    const revised: BallEvent = {
      ...latest,
      voided: false,
      ...changes,
      id: uuid(),
      sequence,
      revision: latest.revision + 1,
      scorerId: user.id,
      createdAt: new Date().toISOString(),
    };
    await db.outbox.add({
      matchId: matchId!,
      kind: 'event',
      payload: revised,
      inningsId: current.innings.id,
      createdAt: revised.createdAt,
      lastError: null,
    });
    setSheet({ type: 'none' });
    await loadLocal();
    void syncOutbox();
  }

  function onPad(action: PadAction) {
    if (action.kind === 'undo') return void undoLast();
    if (!readyToScore) return;
    if (action.kind === 'bat') {
      void appendEvent({ ...action.score });
    } else if (action.kind === 'wide') {
      // One tap for the everyday wide: +1, no legal ball.
      void appendEvent({ extraType: 'WIDE', extraRuns: 1 });
    } else if (action.kind === 'noball') {
      // One tap for the everyday no-ball: +1 penalty, batter faced it.
      void appendEvent({ extraType: 'NO_BALL', extraRuns: 1 });
    } else if (action.kind === 'runs') {
      setSheet({ type: 'runs' });
    } else if (action.kind === 'extras') {
      setSheet({ type: 'extras' });
    } else if (action.kind === 'wicket') {
      setSheet({ type: 'wicket' });
    } else {
      setSheet({ type: 'leg' });
    }
  }

  async function startMatch() {
    await api(`/api/matches/${matchId}/start`, {
      method: 'POST',
      body: {
        tossWinnerTeamId: tossWinner,
        tossDecision,
        battingPowerplayOver: batPP,
        bowlingPowerplayOver: bowlPP,
      },
    });
    await refreshMatchCache(matchId!);
    await loadLocal();
  }

  async function startSecondInnings() {
    const first = inningsList[0];
    if (!bundle || !first) return;
    const id = uuid();
    // Local innings so scoring continues offline; the op replays on sync.
    const localInnings: BundleInnings = {
      id,
      number: 2,
      battingTeamId: first.innings.bowlingTeamId,
      bowlingTeamId: first.innings.battingTeamId,
      target: first.state.totalRuns + 1,
      balls: [],
    };
    const newBundle = { ...bundle, innings: [...bundle.innings, localInnings] };
    await db.matchCache.put({ id: matchId!, bundle: newBundle, cachedAt: new Date().toISOString() });
    await db.outbox.add({
      matchId: matchId!,
      kind: 'innings2',
      payload: { id },
      inningsId: null,
      createdAt: new Date().toISOString(),
      lastError: null,
    });
    setPendingBowler(null);
    await loadLocal();
    void syncOutbox();
  }

  async function completeMatch() {
    await db.outbox.add({
      matchId: matchId!,
      kind: 'complete',
      payload: null,
      inningsId: null,
      createdAt: new Date().toISOString(),
      lastError: null,
    });
    await syncOutbox();
    refreshMatchCache(matchId!).then(loadLocal).catch(() => undefined);
  }

  // ---- Render ---------------------------------------------------------------
  if (!bundle) return <p className="muted">{error ?? 'Loading match…'}</p>;

  if (bundle.status === 'SCHEDULED' && bundle.innings.length === 0) {
    return (
      <div className="card">
        <h2>
          {bundle.teamA.name} v {bundle.teamB.name}
        </h2>
        <p className="muted">
          Game {bundle.number} · {bundle.oversPerInnings} overs · {bundle.playersPerSide} a side
        </p>
        {canScore ? (
          <>
            <label>Toss won by</label>
            <select value={tossWinner} onChange={(e) => setTossWinner(e.target.value)}>
              <option value="">Choose…</option>
              <option value={bundle.teamA.id}>{bundle.teamA.name}</option>
              <option value={bundle.teamB.id}>{bundle.teamB.name}</option>
            </select>
            <label>Decision</label>
            <div className="tabs">
              <button className={tossDecision === 'BAT' ? 'active' : ''} onClick={() => setTossDecision('BAT')}>
                Bat first
              </button>
              <button className={tossDecision === 'BOWL' ? 'active' : ''} onClick={() => setTossDecision('BOWL')}>
                Bowl first
              </button>
            </div>
            <label>Batting powerplay over (each innings)</label>
            <select value={batPP} onChange={(e) => setBatPP(Number(e.target.value))}>
              {Array.from({ length: bundle.oversPerInnings }, (_, i) => (
                <option key={i + 1} value={i + 1}>Over {i + 1}</option>
              ))}
            </select>
            <label>Bowling powerplay over (each innings)</label>
            <select value={bowlPP} onChange={(e) => setBowlPP(Number(e.target.value))}>
              {Array.from({ length: bundle.oversPerInnings }, (_, i) => (
                <option key={i + 1} value={i + 1}>Over {i + 1}</option>
              ))}
            </select>
            <div className="actions">
              <button onClick={startMatch} disabled={!tossWinner}>
                Start match
              </button>
            </div>
            <p className="muted">Download happens automatically — once the match is open you can score fully offline.</p>
          </>
        ) : (
          <p className="muted">Waiting for the scorer to start the match.</p>
        )}
      </div>
    );
  }

  const secondReady =
    inningsList.length === 1 && inningsList[0]?.state.inningsComplete && bundle.status !== 'COMPLETED';
  const matchOver = inningsList.length === 2 && inningsList[1]?.state.inningsComplete;
  const chase = inningsList.length === 2 ? inningsList[1] : null;

  return (
    <>
      <div className="tabs">
        <button className={tab === 'live' ? 'active' : ''} onClick={() => setTab('live')}>Live</button>
        <button className={tab === 'feed' ? 'active' : ''} onClick={() => setTab('feed')}>📣 Feed</button>
        <button className={tab === 'card' ? 'active' : ''} onClick={() => setTab('card')}>Scorecard</button>
        <button className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}>Balls</button>
      </div>

      {tab === 'live' && current && (
        <>
          <div className="scoreboard">
            <div className="line">
              <span>
                {battingTeam?.name} <span style={{ opacity: 0.7 }}>batting</span>
              </span>
              <span>{current.state.oversDisplay} / {bundle.oversPerInnings} ov</span>
            </div>
            <div className="big">
              {current.state.totalRuns}/{current.state.wickets}
            </div>
            <div className="sub">
              CRR {current.state.currentRunRate ?? '—'}
              {current.state.overs.find((o) => o.overNumber === current.state.currentOverNumber)?.isBattingPowerplay && ' · 🔋 batting powerplay'}
            </div>
            {current.state.runsRequired != null && current.state.runsRequired > 0 && (
              <div className="target">
                Need {current.state.runsRequired} from {bundle.oversPerInnings * 6 - current.state.legalBalls} balls
                {current.state.requiredRunRate != null && ` (RRR ${current.state.requiredRunRate})`}
              </div>
            )}
          </div>

          <div className="batters-line">
            <div className={`batter-chip ${strikerId ? 'on-strike' : ''}`}>
              <div className="name">
                {strikerId ? nameOf(strikerId) : '—'} ★
                {strikerId && (current.state.batters.find((b) => b.playerId === strikerId)?.legWarnings ?? 0) > 0 && (
                  <span className="warn-dot">LEG⚠</span>
                )}
              </div>
              <span className="muted">
                {current.state.batters.find((b) => b.playerId === strikerId)?.runs ?? 0} (
                {current.state.batters.find((b) => b.playerId === strikerId)?.ballsFaced ?? 0})
              </span>
            </div>
            <div className="batter-chip">
              {lastManIn ? (
                <>
                  <div className="name">🧍 Last man stands</div>
                  <span className="muted">keeps strike — no rotation</span>
                </>
              ) : (
                <>
                  <div className="name">{nonStrikerId ? nameOf(nonStrikerId) : '—'}</div>
                  <span className="muted">
                    {current.state.batters.find((b) => b.playerId === nonStrikerId)?.runs ?? 0} (
                    {current.state.batters.find((b) => b.playerId === nonStrikerId)?.ballsFaced ?? 0})
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="bowler-chip" style={{ marginBottom: 12 }}>
            <div className="name">🎳 {bowlerId ? nameOf(bowlerId) : 'Choose bowler'}</div>
            {bowlerId && (
              <span className="muted">
                {current.state.bowlers.find((b) => b.playerId === bowlerId)?.oversDisplay ?? '0.0'} ov ·{' '}
                {current.state.bowlers.find((b) => b.playerId === bowlerId)?.runsConceded ?? 0} r ·{' '}
                {current.state.bowlers.find((b) => b.playerId === bowlerId)?.wickets ?? 0} w
                {' · '}{current.state.ballsRemainingInOver} balls left
              </span>
            )}
          </div>

          {current.state.overs.length > 0 && (
            <div className="over-balls">
              {(current.state.overs[current.state.overs.length - 1]?.deliveries ?? []).map((d) => (
                <button
                  key={d.id}
                  className={`ball-pill ${d.wicket ? 'w' : d.extraType ? 'extra' : d.batterRuns >= 4 ? 'b4' : ''}`}
                  style={{ cursor: 'pointer' }}
                  onClick={() => canScore && setSheet({ type: 'edit', sequence: d.sequence })}
                  title="Tap to correct this ball"
                >
                  {d.wicket ? 'W' : d.extraType ? `${d.runsTotal}${d.extraType[0].toLowerCase()}` : d.batterRuns}
                </button>
              ))}
            </div>
          )}

          {canScore && !current.state.inningsComplete && (
            <ScorePad onAction={onPad} disabled={!readyToScore} />
          )}

          {current.state.inningsComplete && (
            <div className="card">
              <h2>
                Innings over — {current.state.totalRuns}/{current.state.wickets}
                <span className="muted"> ({current.state.completionReason?.toLowerCase().replaceAll('_', ' ')})</span>
              </h2>
              {canScore && bundle.status !== 'COMPLETED' && (
                <p>
                  <button className="btn-small btn-ghost" onClick={undoLast}>
                    ↩ Undo last ball (mis-hit?)
                  </button>
                </p>
              )}
              {secondReady && canScore && (
                <button onClick={startSecondInnings}>Start 2nd innings →</button>
              )}
              {matchOver && (
                <>
                  <p>
                    {chase && chase.state.totalRuns > inningsList[0].state.totalRuns
                      ? `${battingTeam?.name} win`
                      : chase && chase.state.totalRuns < inningsList[0].state.totalRuns
                        ? `${bowlingTeam?.name} win`
                        : 'Match tied'}
                  </p>
                  {canScore && bundle.status !== 'COMPLETED' && (
                    <button onClick={completeMatch}>Confirm result & complete match</button>
                  )}
                </>
              )}
            </div>
          )}
        </>
      )}

      {tab === 'feed' && (
        <>
          {inningsList
            .slice()
            .reverse()
            .map((i) => {
              const teamName =
                i.innings.battingTeamId === bundle.teamA.id ? bundle.teamA.name : bundle.teamB.name;
              const lines = generateCommentary(i.state, nameOf, teamName).reverse();
              return (
                <div className="card feed" key={i.innings.id}>
                  <h2>📣 Innings {i.innings.number} — {teamName}</h2>
                  {lines.length === 0 && <p className="muted">First ball coming up…</p>}
                  {lines.map((l) => (
                    <div key={l.id} className={`feed-line feed-${l.kind}`}>
                      {l.ball && <span className="feed-ball">{l.ball}</span>}
                      <span className="feed-text">{l.text}</span>
                    </div>
                  ))}
                </div>
              );
            })}
        </>
      )}

      {tab === 'card' &&
        inningsList.map((i) => (
          <Scorecard
            key={i.innings.id}
            state={i.state}
            nameOf={nameOf}
            title={`Innings ${i.innings.number} — ${i.innings.battingTeamId === bundle.teamA.id ? bundle.teamA.name : bundle.teamB.name}`}
          />
        ))}

      {tab === 'history' && current && (
        <div className="card">
          <h2>Ball-by-ball (tap to correct)</h2>
          {current.state.deliveries
            .slice()
            .reverse()
            .map((d) => (
              <div
                key={d.id}
                className="row"
                style={{ cursor: canScore ? 'pointer' : 'default' }}
                onClick={() => canScore && setSheet({ type: 'edit', sequence: d.sequence })}
              >
                <span>
                  {d.overNumber}.{d.ballInOver} {nameOf(d.bowlerId)} → {nameOf(d.strikerId)}
                </span>
                <span className="muted">
                  {d.wicket ? `W ${d.wicket.dismissalType}` : `${d.runsTotal} run${d.runsTotal === 1 ? '' : 's'}`}
                  {d.wallRuns > 0 ? ` (${d.wallRuns}-wall${d.ranRuns ? ` +${d.ranRuns} ran` : ''})` : d.ranRuns > 0 ? ' (ran)' : ''}
                  {d.extraType ? ` (${d.extraType.toLowerCase().replaceAll('_', ' ')})` : ''}
                  {d.legWarning ? ` ⚠${d.legType === 'ROOF' ? 'roof' : 'leg'}` : ''}
                </span>
              </div>
            ))}
        </div>
      )}

      {/* ---- Sheets ---- */}
      {needBatters && canScore && current && battingTeam && (
        <BatterSheet
          team={battingTeam}
          state={current.state}
          strikerId={strikerId}
          nonStrikerId={nonStrikerId}
          onPick={(id, end) => (end === 'striker' ? setPendingStriker(id) : setPendingNonStriker(id))}
          onUndo={current.state.deliveries.length > 0 ? undoLast : undefined}
        />
      )}
      {needBowler && canScore && current && bowlingTeam && (
        <BowlerSheet
          team={bowlingTeam}
          state={current.state}
          onPick={setPendingBowler}
          onUndo={current.state.deliveries.length > 0 ? undoLast : undefined}
        />
      )}
      {sheet.type === 'extras' && current && (
        <ExtrasSheet
          onClose={() => setSheet({ type: 'none' })}
          onSubmit={(payload) => {
            setSheet({ type: 'none' });
            void appendEvent(payload);
          }}
        />
      )}
      {sheet.type === 'runs' && current && (
        <RunsSheet
          onClose={() => setSheet({ type: 'none' })}
          onSubmit={(score) => {
            setSheet({ type: 'none' });
            void appendEvent({ ...score });
          }}
        />
      )}
      {sheet.type === 'leg' && current && strikerId && (
        <Sheet title={`Leg — ${nameOf(strikerId)}`} onClose={() => setSheet({ type: 'none' })}>
          <p className="muted">
            LBW appeals and roof hits both count as legs: the first is a warning, the second (of
            either kind) is out. A roof leg can also award 2 runs.{' '}
            <strong>
              {`${nameOf(strikerId)} has ${current.state.batters.find((b) => b.playerId === strikerId)?.legWarnings ?? 0} leg(s).`}
            </strong>
          </p>
          <div className="choice-grid">
            <button
              className="pad-leg full"
              onClick={() => {
                setSheet({ type: 'none' });
                void appendEvent({ legWarning: true, legType: 'LBW' });
              }}
            >
              ⚠ LBW leg (warning, not out)
            </button>
            <button
              className="pad-leg"
              onClick={() => {
                setSheet({ type: 'none' });
                void appendEvent({ legWarning: true, legType: 'ROOF' });
              }}
            >
              ⚠ Roof leg (no runs)
            </button>
            <button
              className="pad-leg"
              onClick={() => {
                setSheet({ type: 'none' });
                void appendEvent({
                  legWarning: true,
                  legType: 'ROOF',
                  batterRuns: 2,
                  wallRuns: 2,
                });
              }}
            >
              ⚠ Roof leg + 2 runs
            </button>
            <button
              className="pad-wicket btn-danger"
              onClick={() => {
                setSheet({ type: 'none' });
                void appendEvent({
                  wicket: { dismissalType: 'LBW', dismissedPlayerId: strikerId },
                });
              }}
            >
              OUT — LBW (second leg)
            </button>
            <button
              className="pad-wicket btn-danger"
              onClick={() => {
                setSheet({ type: 'none' });
                void appendEvent({
                  wicket: { dismissalType: 'ROOF', dismissedPlayerId: strikerId },
                });
              }}
            >
              OUT — Roof (second leg)
            </button>
          </div>
        </Sheet>
      )}
      {sheet.type === 'wicket' && current && strikerId && nonStrikerId && bowlingTeam && (
        <WicketSheet
          strikerId={strikerId}
          nonStrikerId={nonStrikerId}
          fielders={bowlingTeam}
          nameOf={nameOf}
          onClose={() => setSheet({ type: 'none' })}
          onSubmit={(payload) => {
            setSheet({ type: 'none' });
            void appendEvent(payload);
          }}
        />
      )}
      {sheet.type === 'edit' && current && (
        <EditSheet
          sequence={sheet.sequence}
          events={current.events}
          nameOf={nameOf}
          onClose={() => setSheet({ type: 'none' })}
          onEdit={editBall}
        />
      )}
    </>
  );
}

// ---- Detail sheets ----------------------------------------------------------

function BatterSheet({
  team,
  state,
  strikerId,
  nonStrikerId,
  onPick,
  onUndo,
}: {
  team: BundleTeam;
  state: InningsState;
  strikerId: string | null;
  nonStrikerId: string | null;
  onPick: (id: string, end: 'striker' | 'nonStriker') => void;
  onUndo?: () => void;
}) {
  const out = new Set(state.batters.filter((b) => b.out).map((b) => b.playerId));
  const atCrease = new Set([strikerId, nonStrikerId].filter(Boolean) as string[]);
  const available = team.members.filter((m) => !out.has(m.playerId) && !atCrease.has(m.playerId));
  const end: 'striker' | 'nonStriker' = strikerId ? 'nonStriker' : 'striker';
  return (
    <div className="sheet-backdrop">
      <div className="sheet">
        <h2>{end === 'striker' ? 'Who is on strike?' : 'Who is at the other end?'}</h2>
        <div className="choice-grid">
          {available.map((m) => (
            <button key={m.playerId} className="btn-ghost" onClick={() => onPick(m.playerId, end)}>
              {m.player.firstName} {m.player.lastName}
            </button>
          ))}
        </div>
        {onUndo && (
          <div className="actions">
            <button className="pad-undo" style={{ width: '100%' }} onClick={onUndo}>
              ↩ Undo last ball instead
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function BowlerSheet({
  team,
  state,
  onPick,
  onUndo,
}: {
  team: BundleTeam;
  state: InningsState;
  onPick: (id: string) => void;
  onUndo?: () => void;
}) {
  // League bowling rules enforced right here on the device, offline included.
  const eligibility = bowlerEligibilityForNextOver(
    state,
    team.members.map((m) => m.playerId),
  );
  const nameFor = (id: string) => {
    const m = team.members.find((x) => x.playerId === id);
    return m ? `${m.player.firstName} ${m.player.lastName}` : '?';
  };
  const nextOver = state.overs.filter((o) => o.complete).length + 1;
  return (
    <div className="sheet-backdrop">
      <div className="sheet">
        <h2>Bowler for over {nextOver}</h2>
        <p className="muted">
          Everyone bowls one over; a second over is allowed only as an injury replacement in the
          final over, and never consecutively.
        </p>
        <div className="choice-grid">
          {eligibility.map((e) => (
            <button
              key={e.playerId}
              className="btn-ghost full"
              disabled={!e.eligible}
              onClick={() => onPick(e.playerId)}
            >
              {nameFor(e.playerId)}
              {!e.eligible && <span className="muted"> — {e.reason}</span>}
            </button>
          ))}
        </div>
        {onUndo && (
          <div className="actions">
            <button className="pad-undo" style={{ width: '100%' }} onClick={onUndo}>
              ↩ Undo last ball instead
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function ExtrasSheet({
  onClose,
  onSubmit,
}: {
  onClose: () => void;
  onSubmit: (payload: Partial<BallEvent>) => void;
}) {
  const [extra, setExtra] = useState<'WIDE' | 'NO_BALL' | 'BYE' | 'LEG_BYE'>('WIDE');
  const options = extra === 'WIDE' ? [0, 1, 2, 4] : extra === 'NO_BALL' ? [0, 1, 2, 4, 6] : [1, 2, 3, 4];
  // Strike is inferred: an odd number of runs actually RUN means the batters
  // crossed. Boundaries (4 off a no-ball, 4 wides to the fence) don't cross.
  const crossed = (n: number, isBoundary: boolean) => !isBoundary && extrasRotation(n);
  const labels = { WIDE: 'Wide', NO_BALL: 'No ball', BYE: 'Byes', LEG_BYE: 'Leg byes' } as const;
  return (
    <Sheet title="Extras" onClose={onClose}>
      <div className="tabs">
        {(Object.keys(labels) as Array<keyof typeof labels>).map((k) => (
          <button key={k} className={extra === k ? 'active' : ''} onClick={() => setExtra(k)}>
            {labels[k]}
          </button>
        ))}
      </div>
      <p className="muted">
        {extra === 'WIDE' && '+1 penalty automatically; pick any extra runs completed. Not a legal ball.'}
        {extra === 'NO_BALL' && '+1 penalty automatically; pick runs scored off the bat. Not a legal ball; batter faces it.'}
        {(extra === 'BYE' || extra === 'LEG_BYE') && 'Legal ball; runs go to extras, not the batter.'}
        {' '}Strike changes automatically (⇄) when an odd number of runs are run.
      </p>
      <div className="choice-grid">
        {options.map((n) => {
          const isBoundary = n >= 4;
          const rotate = crossed(n, isBoundary);
          return (
            <button
              key={n}
              onClick={() =>
                onSubmit(
                  extra === 'NO_BALL'
                    ? {
                        extraType: extra,
                        extraRuns: 1,
                        batterRuns: n,
                        ranRuns: isBoundary ? 0 : n,
                        strikeRotated: rotate,
                      }
                    : extra === 'WIDE'
                      ? { extraType: extra, extraRuns: 1 + n, strikeRotated: rotate }
                      : { extraType: extra, extraRuns: n, strikeRotated: rotate },
                )
              }
            >
              {extra === 'NO_BALL' ? `${n} off the bat` : `+${n} run${n === 1 ? '' : 's'}`}
              {rotate ? ' ⇄' : ''}
            </button>
          );
        })}
      </div>
    </Sheet>
  );
}

function RunsSheet({
  onClose,
  onSubmit,
}: {
  onClose: () => void;
  onSubmit: (score: ReturnType<typeof buildBatScore>) => void;
}) {
  const [wall, setWall] = useState<0 | 1 | 2>(0);
  const [ran, setRan] = useState(0);
  const score = buildBatScore({ wall, ran });
  return (
    <Sheet title="Wall + runs" onClose={onClose}>
      <p className="muted">
        Pick the wall value and any runs actually run. Strike is inferred: wall runs never change
        ends; an odd number of ran runs means the batters crossed.
      </p>
      <label>Wall</label>
      <div className="choice-grid">
        {([0, 1, 2] as const).map((w) => (
          <button key={w} className={wall === w ? '' : 'btn-ghost'} onClick={() => setWall(w)}>
            {w === 0 ? 'No wall' : `${w}-run wall`}
          </button>
        ))}
      </div>
      <label>Runs run</label>
      <div className="choice-grid">
        {[0, 1, 2, 3].map((n) => (
          <button key={n} className={ran === n ? '' : 'btn-ghost'} onClick={() => setRan(n)}>
            {n}
          </button>
        ))}
      </div>
      <div className="actions">
        <button disabled={score.batterRuns === 0} onClick={() => onSubmit(score)}>
          Score {score.batterRuns} run{score.batterRuns === 1 ? '' : 's'}
          {score.strikeRotated ? ' — batters cross ⇄' : ' — keep strike'}
        </button>
      </div>
    </Sheet>
  );
}

function WicketSheet({
  strikerId,
  nonStrikerId,
  fielders,
  nameOf,
  onClose,
  onSubmit,
}: {
  strikerId: string;
  nonStrikerId: string;
  fielders: BundleTeam;
  nameOf: (id: string) => string;
  onClose: () => void;
  onSubmit: (payload: Partial<BallEvent>) => void;
}) {
  const [type, setType] = useState<DismissalType | null>(null);
  const [who, setWho] = useState(strikerId);
  const [fielder, setFielder] = useState<string | null>(null);
  const [runs, setRuns] = useState(0);
  const needsFielder = type === 'CAUGHT' || type === 'RUN_OUT' || type === 'STUMPED';
  const types: DismissalType[] = ['BOWLED', 'CAUGHT', 'RUN_OUT', 'LBW', 'ROOF', 'STUMPED', 'HIT_WICKET', 'RETIRED', 'OTHER'];
  return (
    <Sheet title="Wicket!" onClose={onClose}>
      {!type ? (
        <div className="choice-grid">
          {types.map((t) => (
            <button key={t} className="btn-ghost" onClick={() => setType(t)}>
              {t.replaceAll('_', ' ').toLowerCase()}
            </button>
          ))}
        </div>
      ) : (
        <>
          <p>
            <strong>{type.replaceAll('_', ' ')}</strong>
          </p>
          {type === 'RUN_OUT' && (
            <>
              <label>Who is out?</label>
              <div className="choice-grid">
                {[strikerId, nonStrikerId].map((id) => (
                  <button key={id} className={who === id ? '' : 'btn-ghost'} onClick={() => setWho(id)}>
                    {nameOf(id)}
                  </button>
                ))}
              </div>
              <label>Runs completed before the run out</label>
              <div className="choice-grid">
                {[0, 1, 2, 3].map((n) => (
                  <button key={n} className={runs === n ? '' : 'btn-ghost'} onClick={() => setRuns(n)}>
                    {n}
                  </button>
                ))}
              </div>
            </>
          )}
          {needsFielder && (
            <>
              <label>{type === 'CAUGHT' ? 'Caught by' : type === 'STUMPED' ? 'Stumped by' : 'Fielder'}</label>
              <div className="choice-grid">
                {fielders.members.map((m) => (
                  <button
                    key={m.playerId}
                    className={fielder === m.playerId ? '' : 'btn-ghost'}
                    onClick={() => setFielder(m.playerId)}
                  >
                    {m.player.firstName} {m.player.lastName}
                  </button>
                ))}
              </div>
            </>
          )}
          <div className="actions">
            <button
              className="btn-danger"
              disabled={needsFielder && !fielder}
              onClick={() =>
                onSubmit({
                  batterRuns: type === 'RUN_OUT' ? runs : 0,
                  ranRuns: type === 'RUN_OUT' ? runs : 0,
                  strikeRotated: type === 'RUN_OUT' ? extrasRotation(runs) : false,
                  wicket: {
                    dismissalType: type,
                    dismissedPlayerId: type === 'RUN_OUT' ? who : strikerId,
                    fielderId: fielder,
                  },
                })
              }
            >
              Confirm wicket
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}

function EditSheet({
  sequence,
  events,
  nameOf,
  onClose,
  onEdit,
}: {
  sequence: number;
  events: BallEvent[];
  nameOf: (id: string) => string;
  onClose: () => void;
  onEdit: (sequence: number, changes: Partial<BallEvent>) => void;
}) {
  const latest = latestRevisionFor(events, sequence);
  if (!latest) return null;
  return (
    <Sheet title={`Correct ball #${sequence}`} onClose={onClose}>
      <p className="muted">
        {nameOf(latest.bowlerId)} to {nameOf(latest.strikerId)} — currently{' '}
        {latest.wicket ? `W ${latest.wicket.dismissalType}` : `${latest.batterRuns + latest.extraRuns} runs`}
        {latest.extraType ? ` (${latest.extraType.toLowerCase()})` : ''}. Corrections append a new
        revision — the original stays in the audit trail.
      </p>
      <label>Change runs off the bat (as ran runs; strike unchanged — toggle below)</label>
      <div className="choice-grid">
        {[0, 1, 2, 3, 4, 6].map((n) => (
          <button
            key={n}
            className="btn-ghost"
            onClick={() =>
              onEdit(sequence, {
                batterRuns: n,
                wallRuns: 0,
                ranRuns: n >= 4 ? 0 : n,
                extraType: null,
                extraRuns: 0,
                wicket: null,
                legWarning: false,
                legType: null,
              })
            }
          >
            {n}
          </button>
        ))}
      </div>
      <label>Strike</label>
      <div className="choice-grid">
        <button className="btn-ghost" onClick={() => onEdit(sequence, { strikeRotated: !latest.strikeRotated })}>
          {latest.strikeRotated ? 'Set: did NOT rotate' : 'Set: DID rotate'}
        </button>
        <button className="btn-ghost" onClick={() => onEdit(sequence, { voided: true })}>
          🗑 Remove this ball entirely
        </button>
      </div>
    </Sheet>
  );
}
