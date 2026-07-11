import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.js';

interface PlayerRef {
  id: string;
  firstName: string;
  lastName: string;
}
interface SeriesDetail {
  id: string;
  name: string;
  number: number;
  status: string;
  seasonId: string;
  season: { id: string; name: string; league: { name: string } };
  availabilities: Array<{ playerId: string; status: string; player: PlayerRef }>;
  selections: Array<{ playerId: string; selected: boolean; reason: string | null; player: PlayerRef }>;
  teams: Array<{
    id: string;
    name: string;
    captainId: string;
    captain: PlayerRef;
    members: Array<{ playerId: string; player: PlayerRef }>;
  }>;
  draftPicks: Array<{ pickNumber: number; teamId: string; playerId: string; player: PlayerRef }>;
  matches: Array<{ id: string; number: number; status: string; resultSummary: string | null }>;
}
interface Candidate {
  playerId: string;
  name: string;
  availability: string;
  selectedCountThisSeason: number;
  missedLastSeries: boolean;
  score: number;
  suggested: boolean;
}
interface DraftPool {
  pool: Array<{ playerId: string; name: string }>;
  nextPickNumber: number;
  nextTeamId: string | null;
}

const name = (p: PlayerRef) => `${p.firstName} ${p.lastName}`;

export function SeriesPage() {
  const { seriesId } = useParams();
  const { isAdmin, user, canScore } = useAuth();
  const [series, setSeries] = useState<SeriesDetail | null>(null);
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [pool, setPool] = useState<DraftPool | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [captainA, setCaptainA] = useState('');
  const [captainB, setCaptainB] = useState('');

  const load = useCallback(() => {
    api<SeriesDetail>(`/api/series/${seriesId}`)
      .then((s) => {
        setSeries(s);
        if (s.teams.length === 2) {
          api<DraftPool>(`/api/series/${seriesId}/draft/pool`).then(setPool).catch(() => undefined);
        }
      })
      .catch((e) => setError(e.message));
  }, [seriesId]);
  useEffect(load, [load]);

  if (!series) return <p className="muted">{error ?? 'Loading…'}</p>;

  const myPlayerId = user?.playerId;
  const myAvailability = series.availabilities.find((a) => a.playerId === myPlayerId)?.status;
  const selectedList = series.selections.filter((s) => s.selected);
  const teamById = new Map(series.teams.map((t) => [t.id, t]));
  const iAmCaptain = series.teams.some((t) => t.captainId === myPlayerId);

  async function submitAvailability(status: string) {
    await api(`/api/series/${series!.id}/availability`, {
      method: 'PUT',
      body: { playerId: myPlayerId, status },
    });
    load();
  }

  async function loadSuggestions() {
    const cs = await api<Candidate[]>(`/api/series/${series!.id}/selection/suggest`);
    setCandidates(cs);
    setPicked(new Set(cs.filter((c) => c.suggested).map((c) => c.playerId)));
  }

  async function confirmSelection() {
    if (!candidates) return;
    await api(`/api/series/${series!.id}/selection/confirm`, {
      method: 'POST',
      body: {
        selections: candidates.map((c) => ({
          playerId: c.playerId,
          selected: picked.has(c.playerId),
          reason: picked.has(c.playerId) ? null : 'Rotation / availability',
        })),
      },
    });
    setCandidates(null);
    load();
  }

  async function createTeams() {
    await api(`/api/series/${series!.id}/teams`, {
      method: 'POST',
      body: { name: `Team ${selectedList.find((s) => s.playerId === captainA)?.player.firstName ?? 'A'}`, captainId: captainA },
    });
    await api(`/api/series/${series!.id}/teams`, {
      method: 'POST',
      body: { name: `Team ${selectedList.find((s) => s.playerId === captainB)?.player.firstName ?? 'B'}`, captainId: captainB },
    });
    load();
  }

  async function draftPick(teamId: string, playerId: string, suggested: boolean) {
    await api(`/api/series/${series!.id}/draft/picks`, {
      method: 'POST',
      body: { teamId, playerId, suggested },
    });
    load();
  }

  async function createMatch() {
    await api('/api/matches', {
      method: 'POST',
      body: {
        seriesId: series!.id,
        number: series!.matches.length + 1,
        teamAId: series!.teams[0].id,
        teamBId: series!.teams[1].id,
        battingPowerplayOver: 2,
        bowlingPowerplayOver: 5,
      },
    });
    load();
  }

  return (
    <>
      <div className="card">
        <h2>
          {series.season.league.name} · {series.season.name} · {series.name}
        </h2>
        <span className="badge">{series.status}</span>
      </div>

      {/* Availability */}
      <div className="card">
        <h2>Availability</h2>
        {myPlayerId && (
          <div className="row">
            <span>My availability</span>
            <div style={{ display: 'flex', gap: 6 }}>
              {['AVAILABLE', 'MAYBE', 'UNAVAILABLE'].map((s) => (
                <button
                  key={s}
                  className={`btn-small ${myAvailability === s ? '' : 'btn-ghost'}`}
                  onClick={() => submitAvailability(s)}
                >
                  {s === 'AVAILABLE' ? '✓ In' : s === 'MAYBE' ? '? Maybe' : '✗ Out'}
                </button>
              ))}
            </div>
          </div>
        )}
        {series.availabilities.map((a) => (
          <div key={a.playerId} className="row">
            <span>{name(a.player)}</span>
            <span className={`badge ${a.status === 'UNAVAILABLE' ? 'red' : a.status === 'MAYBE' ? 'offline' : ''}`}>
              {a.status.toLowerCase()}
            </span>
          </div>
        ))}
        {series.availabilities.length === 0 && <p className="muted">No responses yet.</p>}
      </div>

      {/* Selection */}
      <div className="card">
        <h2>Squad selection (12)</h2>
        {series.selections.length > 0 && !candidates && (
          <>
            {series.selections.map((s) => (
              <div key={s.playerId} className="row">
                <span>{name(s.player)}</span>
                {s.selected ? (
                  <span className="badge">selected</span>
                ) : (
                  <span className="muted">{s.reason ?? 'not selected'}</span>
                )}
              </div>
            ))}
          </>
        )}
        {isAdmin && !candidates && (
          <button className="btn-small" onClick={loadSuggestions}>
            {series.selections.length ? 'Revise selection' : 'Suggest fair selection'}
          </button>
        )}
        {candidates && (
          <>
            <p className="muted">
              Sorted by fairness score (availability, rotation, games missed). Tap to toggle. {picked.size}/12 picked.
            </p>
            {candidates.map((c) => (
              <div
                key={c.playerId}
                className="row"
                style={{ cursor: 'pointer', opacity: c.availability === 'UNAVAILABLE' ? 0.5 : 1 }}
                onClick={() =>
                  setPicked((prev) => {
                    const next = new Set(prev);
                    if (next.has(c.playerId)) next.delete(c.playerId);
                    else next.add(c.playerId);
                    return next;
                  })
                }
              >
                <span>
                  {picked.has(c.playerId) ? '☑' : '☐'} {c.name}
                  {c.missedLastSeries && <span className="warn-dot"> missed last</span>}
                </span>
                <span className="muted">
                  {c.availability.toLowerCase()} · picked {c.selectedCountThisSeason}× · {c.score}
                </span>
              </div>
            ))}
            <div className="actions">
              <button onClick={confirmSelection} disabled={picked.size !== 12}>
                Confirm {picked.size}/12
              </button>
              <button className="btn-ghost" onClick={() => setCandidates(null)}>
                Cancel
              </button>
            </div>
          </>
        )}
      </div>

      {/* Captains & draft */}
      {selectedList.length === 12 && (
        <div className="card">
          <h2>Teams & draft</h2>
          {series.teams.length < 2 && isAdmin && (
            <>
              <label>Captain A</label>
              <select value={captainA} onChange={(e) => setCaptainA(e.target.value)}>
                <option value="">Choose…</option>
                {selectedList.map((s) => (
                  <option key={s.playerId} value={s.playerId}>{name(s.player)}</option>
                ))}
              </select>
              <label>Captain B</label>
              <select value={captainB} onChange={(e) => setCaptainB(e.target.value)}>
                <option value="">Choose…</option>
                {selectedList
                  .filter((s) => s.playerId !== captainA)
                  .map((s) => (
                    <option key={s.playerId} value={s.playerId}>{name(s.player)}</option>
                  ))}
              </select>
              <div className="actions">
                <button onClick={createTeams} disabled={!captainA || !captainB}>
                  Assign captains
                </button>
              </div>
            </>
          )}

          {series.teams.map((t) => (
            <div key={t.id}>
              <h3>
                {t.name} — captain {name(t.captain)}
              </h3>
              {t.members.map((m) => (
                <div key={m.playerId} className="row">
                  <span>
                    {name(m.player)} {m.playerId === t.captainId && '©'}
                  </span>
                </div>
              ))}
            </div>
          ))}

          {pool && pool.pool.length > 0 && (isAdmin || iAmCaptain) && (
            <>
              <h3>
                Draft — pick {pool.nextPickNumber}: {teamById.get(pool.nextTeamId ?? '')?.name ?? '—'} to choose
              </h3>
              {pool.pool.map((p) => (
                <div key={p.playerId} className="row">
                  <span>{p.playerId === pool.pool[0]?.playerId ? `⭐ ${p.name}` : p.name}</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {series.teams.map((t) => (
                      <button
                        key={t.id}
                        className={`btn-small ${t.id === pool.nextTeamId ? '' : 'btn-ghost'}`}
                        disabled={!isAdmin && t.captainId !== myPlayerId}
                        onClick={() => draftPick(t.id, p.playerId, t.id === pool.nextTeamId)}
                      >
                        → {t.name}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              <p className="muted">⭐ suggested next pick · suggested team highlighted — captains may override.</p>
            </>
          )}

          {series.draftPicks.length > 0 && (
            <>
              <h3>Draft sequence</h3>
              {series.draftPicks.map((p) => (
                <div key={p.pickNumber} className="row">
                  <span>
                    #{p.pickNumber} {name(p.player)}
                  </span>
                  <span className="muted">{teamById.get(p.teamId)?.name}</span>
                </div>
              ))}
            </>
          )}
        </div>
      )}

      {/* Matches */}
      <div className="card">
        <h2>Games</h2>
        {series.matches.map((m) => (
          <Link key={m.id} to={`/matches/${m.id}`} className="list-link row">
            <span>Game {m.number}</span>
            <span className="muted">
              {m.status === 'COMPLETED' ? m.resultSummary : m.status.toLowerCase()}
            </span>
          </Link>
        ))}
        {isAdmin && series.teams.length === 2 && series.matches.length < 3 && (
          <button className="btn-small" onClick={createMatch}>
            + Create game {series.matches.length + 1}
          </button>
        )}
      </div>
    </>
  );
}
